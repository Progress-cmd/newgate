// Rendu de la stack d'une instance (D-53), au modèle /srv/stacks : compose.yaml, README.md,
// deploy.sh, secrets.sh et le realm Keycloak. Fonction pure : aucune lecture de secret, aucun accès
// réseau ; les empreintes des images NewGate viennent de verify.ts, déjà vérifiées par cosign.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import type { Instance } from '../instance.ts';
import { traefikLabels } from './profiles/traefik.ts';
import { internalHost, renderSecretsScript, type SecretFile, secretPath } from './secrets.ts';

export type NewgateImage = 'core' | 'worker' | 'web';

/** Images tierces, épinglées par empreinte d'index (multi-architecture). */
export const THIRD_PARTY_IMAGES = {
  postgres:
    'postgres:18.7-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411',
  keycloak:
    'quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43',
  seaweedfs:
    'chrislusf/seaweedfs:4.56@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d',
} as const;

const ROOT = join(import.meta.dirname, '..', '..', '..');

export interface Templates {
  deploy: string;
  readme: string;
  realm: string;
}

export function loadTemplates(): Templates {
  const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8');
  return {
    deploy: read('infra', 'stack', 'deploy.sh'),
    readme: read('infra', 'stack', 'README.md.tmpl'),
    realm: read('infra', 'services', 'keycloak', 'realm-prod.json'),
  };
}

export interface Release {
  commit: string;
  digests: Record<NewgateImage, string>;
}

const BUCKET = 'newgate';
const S3_ENDPOINT = `http://${internalHost('seaweedfs')}:8333`;
const KEYCLOAK_URL = `http://${internalHost('keycloak')}:8080`;

const issuer = (i: Instance) => `https://${i.hosts.auth}/realms/newgate`;

/** Durcissement commun : modèle /srv/stacks. */
function hardened(name: string, memory: string, pids: number, readOnly = true) {
  return {
    container_name: internalHost(name),
    mem_limit: memory,
    pids_limit: pids,
    security_opt: ['no-new-privileges:true'],
    cap_drop: ['ALL'],
    read_only: readOnly,
    tmpfs: ['/tmp'],
  };
}

const health = (test: string[], startPeriod = '30s') => ({
  test,
  interval: '10s',
  timeout: '5s',
  retries: 6,
  start_period: startPeriod,
});

const envFile = (i: Instance, file: SecretFile) => [secretPath(i, file)];

function composeOf(instance: Instance, release: Release) {
  const image = (name: NewgateImage) =>
    `${instance.images.registry}/${instance.images.owner}/newgate-${name}:sha-${release.commit}@${release.digests[name]}`;
  const user = `${String(instance.uid)}:${String(instance.gid)}`;
  const data = instance.paths.data;
  const labels = traefikLabels(instance);
  const proxies = instance.trustedProxies.join(',');
  const s3 = { NEWGATE_S3_ENDPOINT: S3_ENDPOINT, NEWGATE_S3_BUCKET: BUCKET };
  const healthy = { condition: 'service_healthy' };

  return {
    name: 'newgate',
    services: {
      postgres: {
        image: THIRD_PARTY_IMAGES.postgres,
        ...hardened('postgres', instance.memory.postgres, 200),
        restart: 'unless-stopped',
        user,
        tmpfs: ['/tmp', '/var/run/postgresql'],
        env_file: envFile(instance, 'newgate-postgres.env'),
        environment: {
          POSTGRES_USER: 'postgres',
          POSTGRES_DB: 'newgate',
          // Réseau en SCRAM ; socket locale en trust, pour pg_dumpall par docker exec (sauvegarde du
          // serveur) : seul qui entre dans le conteneur l'atteint.
          POSTGRES_INITDB_ARGS: '--auth-host=scram-sha-256',
        },
        volumes: [`${data}/postgres:/var/lib/postgresql`],
        networks: ['db'],
        healthcheck: health(['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U postgres']),
      },
      seaweedfs: {
        image: THIRD_PARTY_IMAGES.seaweedfs,
        ...hardened('seaweedfs', instance.memory.seaweedfs, 200),
        restart: 'unless-stopped',
        user,
        command: [
          'server',
          '-dir=/data',
          // Master, volume et filer n'écoutent que sur la boucle locale : seule l'API S3 (avec
          // authentification) est joignable par le réseau storage.
          '-ip=127.0.0.1',
          '-ip.bind=127.0.0.1',
          '-s3.ip.bind=0.0.0.0',
          '-s3.port.iceberg=0',
          '-s3.port.lance=0',
          '-volume.max=0',
          '-s3',
          '-s3.port=8333',
          '-s3.config=/etc/seaweedfs/s3.json',
        ],
        volumes: [
          `${data}/seaweedfs:/data`,
          `${secretPath(instance, 'newgate-seaweedfs-s3.json')}:/etc/seaweedfs/s3.json:ro`,
        ],
        networks: ['storage'],
        // S3 répond avant que le maître soit élu (jusqu'à 2 minutes) : sain seulement quand le maître
        // est chef et qu'un serveur de volumes s'est inscrit, sinon les écritures échouent.
        healthcheck: health(
          [
            'CMD-SHELL',
            'wget -qO- http://127.0.0.1:9333/cluster/status | grep -q \'"IsLeader":true\' && wget -qO- http://127.0.0.1:9333/dir/status | grep -q \'"DataNodes":\\[{\' && wget -q -O /dev/null http://127.0.0.1:8333/healthz',
          ],
          '180s',
        ),
      },
      keycloak: {
        image: THIRD_PARTY_IMAGES.keycloak,
        // Quarkus reconstruit sa configuration au démarrage (start sans --optimized) : système de
        // fichiers inscriptible.
        ...hardened('keycloak', instance.memory.keycloak, 500, false),
        restart: 'unless-stopped',
        command: ['start', '--import-realm'],
        env_file: envFile(instance, 'newgate-keycloak.env'),
        environment: {
          KC_DB: 'postgres',
          KC_DB_URL: `jdbc:postgresql://${internalHost('postgres')}:5432/keycloak`,
          KC_DB_USERNAME: 'keycloak',
          KC_HOSTNAME: `https://${instance.hosts.auth}`,
          KC_HTTP_ENABLED: 'true',
          KC_PROXY_HEADERS: 'xforwarded',
          KC_PROXY_TRUSTED_ADDRESSES: proxies,
          KC_HEALTH_ENABLED: 'true',
          // core découvre le realm par http://newgate-keycloak:8080 : les URL de service suivent la
          // requête.
          KC_HOSTNAME_BACKCHANNEL_DYNAMIC: 'true',
          KC_DB_POOL_MAX_SIZE: '20',
          // Console d'administration coupée : Keycloak est joignable par edge sans passer par Traefik.
          // L'API d'administration reste (kcadm, compte de service newgate-admin).
          KC_FEATURES_DISABLED: 'admin',
          JAVA_OPTS_KC_HEAP: '-XX:MaxRAMPercentage=65 -XX:InitialRAMPercentage=25',
        },
        volumes: ['./realm-newgate.json:/opt/keycloak/data/import/realm-newgate.json:ro'],
        // Jamais sur storage : SeaweedFS (filer, volumes) n'a pas d'authentification hors de l'API S3.
        networks: ['db', 'edge'],
        depends_on: { postgres: healthy },
        labels: labels.keycloak,
        healthcheck: health(
          [
            'CMD-SHELL',
            // /health/ready répond UP avant la fin du démarrage (import du realm, réponses 503) : la
            // découverte du realm, que core lit au démarrage, doit répondre 200.
            "exec 3<>/dev/tcp/127.0.0.1/8080 && printf 'GET /realms/newgate/.well-known/openid-configuration HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n' >&3 && head -n 1 <&3 | grep -q ' 200 '",
          ],
          '300s',
        ),
      },
      core: {
        image: image('core'),
        ...hardened('core', instance.memory.core, 200),
        restart: 'unless-stopped',
        env_file: envFile(instance, 'newgate-core.env'),
        environment: {
          NEWGATE_OIDC_ISSUER: issuer(instance),
          // Découverte et clés par le réseau interne, sans repasser par Traefik.
          NEWGATE_OIDC_DISCOVERY_BASE: `${KEYCLOAK_URL}/realms/newgate`,
          NEWGATE_HTTP_HOST: '0.0.0.0',
          NEWGATE_HTTP_PORT: '3000',
          NEWGATE_TRUSTED_PROXIES: proxies,
          NEWGATE_LOG_LEVEL: 'info',
          ...s3,
        },
        networks: ['db', 'storage', 'edge'],
        depends_on: { postgres: healthy, seaweedfs: healthy, keycloak: healthy },
        labels: labels.core,
        healthcheck: health([
          'CMD',
          'node',
          '-e',
          "fetch('http://127.0.0.1:3000/health/ready').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
        ]),
      },
      worker: {
        image: image('worker'),
        ...hardened('worker', instance.memory.worker, 100),
        restart: 'unless-stopped',
        env_file: envFile(instance, 'newgate-worker.env'),
        environment: { NEWGATE_LOG_LEVEL: 'info', ...s3 },
        networks: ['db', 'storage'],
        depends_on: { postgres: healthy, seaweedfs: healthy },
        // Le worker n'a pas encore de sonde (pas de port) : vivant tant que son processus l'est.
        healthcheck: health(['CMD-SHELL', 'kill -0 1']),
      },
      web: {
        image: image('web'),
        ...hardened('web', instance.memory.web, 100),
        restart: 'unless-stopped',
        environment: {
          NEWGATE_OIDC_ISSUER: issuer(instance),
          NEWGATE_OIDC_ORIGIN: `https://${instance.hosts.auth}`,
          NEWGATE_OIDC_CLIENT_ID: 'newgate-web',
          NEWGATE_SOURCE_URL: instance.sourceUrl,
          // Caddy écrit ses données et sa configuration : dans /tmp, le reste étant en lecture seule.
          XDG_DATA_HOME: '/tmp/caddy',
          XDG_CONFIG_HOME: '/tmp/caddy',
        },
        networks: ['edge'],
        labels: labels.web,
        healthcheck: health([
          'CMD',
          'wget',
          '-q',
          '-O',
          '/dev/null',
          'http://127.0.0.1:8080/config.json',
        ]),
      },
      // Commandes d'administration : docker compose run --rm admin <commande>. Seul service qui
      // lit newgate-admin.env (superutilisateur Postgres, propriétaire, compte de service Keycloak).
      admin: {
        image: image('core'),
        ...hardened('admin', '256m', 100),
        profiles: ['admin'],
        restart: 'no',
        entrypoint: ['/bin/sh', '-c', 'exec node apps/core/src/main.ts admin "$@"', '--'],
        env_file: envFile(instance, 'newgate-admin.env'),
        environment: { NEWGATE_KEYCLOAK_URL: KEYCLOAK_URL, ...s3 },
        networks: ['db', 'storage'],
      },
    },
    networks: {
      db: { internal: true },
      storage: { internal: true },
      edge: { external: true, name: instance.traefik.network },
    },
  };
}

/** compose.yaml, avec la date de figement en commentaire de chaque image. */
function renderCompose(instance: Instance, release: Release, date: string): string {
  const header = `# Stack NewGate, rendue par pnpm ops:stack pour le commit ${release.commit}.\n# Ne pas modifier à la main : refaire le rendu. Voir README.md.\n`;
  const body = stringify(composeOf(instance, release), { lineWidth: 0 });
  return (
    header +
    body
      .split('\n')
      .map((line) => {
        if (!/^\s+image: /.test(line)) return line;
        const verified = line.includes(`newgate-`) && line.includes(':sha-');
        return `${line}  # figé le ${date}${verified ? ', cosign vérifié' : ''}`;
      })
      .join('\n')
  );
}

export function renderRealm(instance: Instance, templates: Templates): string {
  return templates.realm.replaceAll('__NEWGATE_APP_URL__', `https://${instance.hosts.app}`);
}

function renderReadme(
  instance: Instance,
  release: Release,
  date: string,
  template: string,
): string {
  const values: Record<string, string> = {
    date,
    commit: release.commit,
    app: instance.hosts.app,
    auth: instance.hosts.auth,
    entrypoint: instance.traefik.entrypoint,
    tlsOptions: instance.traefik.tlsOptions,
    data: instance.paths.data,
    secretsDir: instance.paths.secretsDir,
    uid: String(instance.uid),
    gid: String(instance.gid),
    sourceUrl: instance.sourceUrl,
  };
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

export function renderStack(
  instance: Instance,
  release: Release,
  date: string,
  templates: Templates,
): Record<
  'compose.yaml' | 'README.md' | 'deploy.sh' | 'secrets.sh' | 'realm-newgate.json',
  string
> {
  return {
    'compose.yaml': renderCompose(instance, release, date),
    'README.md': renderReadme(instance, release, date, templates.readme),
    'deploy.sh': templates.deploy
      .replaceAll('__NEWGATE_COMMIT__', release.commit)
      .replaceAll('__NEWGATE_SECRETS_DIR__', instance.paths.secretsDir),
    'secrets.sh': renderSecretsScript(instance),
    'realm-newgate.json': renderRealm(instance, templates),
  };
}
