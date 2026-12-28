// Rendu de la stack d'une instance (D-53), au modèle /srv/stacks : compose.yaml, README.md,
// deploy.sh, secrets.sh et le realm Keycloak. Fonction pure : aucune lecture de secret, aucun accès
// réseau ; les empreintes des images NewGate viennent de verify.ts, déjà vérifiées par cosign.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { CLAMD_ENTRYPOINT, CLAMD_USER } from '@newgate/testing';
import { CLAMAV_IMAGE } from '../../devstack/clamav.ts';
import { COLLABORA_IMAGE, collaboraParams } from '../../devstack/office.ts';
import type { Instance } from '../instance.ts';
import {
  MAIL_OUT_BRIDGE,
  renderMailFirewall,
  renderUnboundConf,
  stalwartOutIp,
  UNBOUND_IMAGE,
  unboundIp,
} from './mail-out.ts';
import { autoconfigHosts, mailDomains, renderMailAddresses } from './mail-addresses.ts';
import { CLAMAV_DB_VOLUME, freshclamIp, renderScanFirewall, SCAN_OUT_BRIDGE } from './scan-out.ts';
import { traefikLabels } from './profiles/traefik.ts';
import {
  internalHost,
  MAIL_RELAY_FILE,
  MAIL_TLS_DIR,
  OFFICE_PROOF_KEY_FILE,
  renderSecretsScript,
  type SecretFile,
  secretPath,
} from './secrets.ts';
import {
  ISSUER_SCRIPT,
  ISSUER_URL,
  MAIL_RELAY_SECRET_PATH,
  STALWART_PIN,
  STALWART_TLS_DIR,
  STALWART_RECOVERY_PORT,
  STALWART_GROUPWARE_ALIAS,
  STALWART_URL,
  stalwartConfig,
  stalwartPlan,
} from './stalwart.ts';

export type NewgateImage = 'core' | 'worker' | 'web';
/** Images vérifiées par cosign : celles du commit, et Stalwart (épinglée, construite par stalwart.yml). */
export type VerifiedImage = NewgateImage | 'stalwart';

/** Modules de core et du worker dans la stack : agenda et contacts compris (phase 2.1). */
export const STACK_MODULES = [
  'tenancy',
  'identity',
  'authz',
  'drive',
  'mail',
  'calendar',
  'contacts',
] as const;

/** Le webmail (D-76) n'a de sens que si l'instance reçoit du courrier (`mail` dans instance.yaml). */
export const stackModules = (instance: Instance): readonly string[] =>
  instance.mail === undefined ? STACK_MODULES : [...STACK_MODULES, 'email'];

/** Origine de contenu : aperçus (D-94) et, avec le mail, messages (D-77) ; null sans `hosts.content`. */
export const contentOrigin = (instance: Instance): string | null =>
  instance.hosts.content === undefined ? null : `https://${instance.hosts.content}`;

/** Origine publique de l'éditeur Office (D-85), ou null sur une instance sans éditeur. */
export const officeOrigin = (instance: Instance): string | null =>
  instance.hosts.office === undefined ? null : `https://${instance.hosts.office}`;

/** Images tierces, épinglées par empreinte d'index (multi-architecture). */
export const THIRD_PARTY_IMAGES = {
  postgres:
    'postgres:18.7-alpine@sha256:4239b4eefbca93fc6c8acc998198c6fdccfdf74d1c05f4aebf882998bdc01411',
  keycloak:
    'quay.io/keycloak/keycloak:26.8.2@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43',
  seaweedfs:
    'chrislusf/seaweedfs:4.56@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d',
  unbound: UNBOUND_IMAGE,
} as const;

const ROOT = join(import.meta.dirname, '..', '..', '..');

export interface Templates {
  deploy: string;
  readme: string;
  /** Partie du README propre au mail (D-82). */
  readmeMail: string;
  /** Partie du README propre à l'éditeur Office (D-85). */
  readmeOffice: string;
  /** Partie du README propre aux aperçus (D-94). */
  readmeViewer: string;
  realm: string;
  unbound: string;
  mailFirewall: string;
  mailHost: string;
  mailCert: string;
  walArchive: string;
  walBackup: string;
  /** Coupure et rétablissement d'un compte (D-119). */
  account: string;
  /** Antivirus (D-88) : réglages de clamd et de freshclam, sonde, part de l'hôte, pare-feu de scan-out. */
  clamdConf: string;
  freshclamConf: string;
  canary: string;
  scanHost: string;
  scanFirewall: string;
}

export function loadTemplates(): Templates {
  const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8');
  return {
    deploy: read('infra', 'stack', 'deploy.sh'),
    readme: read('infra', 'stack', 'README.md.tmpl'),
    readmeMail: read('infra', 'stack', 'README.mail.md.tmpl'),
    readmeOffice: read('infra', 'stack', 'README.office.md.tmpl'),
    readmeViewer: read('infra', 'stack', 'README.viewer.md.tmpl'),
    realm: read('infra', 'services', 'keycloak', 'realm-prod.json'),
    unbound: read('infra', 'stack', 'unbound.conf'),
    mailFirewall: read('infra', 'stack', 'mail-firewall.nft'),
    mailHost: read('infra', 'stack', 'mail-host.sh'),
    mailCert: read('infra', 'stack', 'mail-cert.mjs'),
    walArchive: read('infra', 'stack', 'wal-archive.sh'),
    walBackup: read('infra', 'stack', 'wal-backup.sh'),
    account: read('infra', 'stack', 'account.sh'),
    clamdConf: read('infra', 'services', 'clamav', 'clamd.conf'),
    freshclamConf: read('infra', 'services', 'clamav', 'freshclam.conf'),
    canary: read('infra', 'services', 'clamav', 'canary.sh'),
    scanHost: read('infra', 'stack', 'scan-host.sh'),
    scanFirewall: read('infra', 'stack', 'scan-firewall.nft'),
  };
}

export interface Release {
  commit: string;
  digests: Record<VerifiedImage, string>;
}

const BUCKET = 'newgate';
const S3_ENDPOINT = `http://${internalHost('seaweedfs')}:8333`;
const KEYCLOAK_URL = `http://${internalHost('keycloak')}:8080`;

/** Collabora et core, vus l'un de l'autre sur le réseau office. */
const COLLABORA_ADDRESS = `${internalHost('collabora')}:9980`;
const CORE_ADDRESS = `${internalHost('core')}:3000`;
const WOPI_URL = `http://${CORE_ADDRESS}`;

/** clamd, vu du worker sur le réseau scan (D-88, D-89) : TCP, jamais exposé. */
const CLAMD_URL = `tcp://${internalHost('clamd')}:3310`;
/** Volume des temporaires de clamd : disque, à lui seul, hors de la sauvegarde (D-88). */
const CLAMD_TMP_VOLUME = 'newgate-clamd-tmp';

/** Taille Docker (384m, 1g) en Mio : celle que deploy.sh compare à la mémoire disponible. */
const memoryMb = (size: string): number =>
  size.endsWith('g') ? Number.parseInt(size, 10) * 1024 : Number.parseInt(size, 10);

const issuer = (i: Instance) => `https://${i.hosts.auth}/realms/newgate`;

/** Durcissement commun : modèle /srv/stacks. */
function hardened(name: string, memory: string, pids: number, readOnly = true, tmp = true) {
  return {
    container_name: internalHost(name),
    mem_limit: memory,
    pids_limit: pids,
    security_opt: ['no-new-privileges:true'],
    cap_drop: ['ALL'],
    read_only: readOnly,
    // clamd n'en a pas : un tmpfs compterait dans sa mémoire, et il n'écrit que sur ses volumes.
    ...(tmp ? { tmpfs: ['/tmp'] } : {}),
    // Sans borne, des refus en boucle rempliraient le disque : 30 Mio au plus par conteneur.
    logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } },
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

const newgateImage = (instance: Instance, release: Release, name: NewgateImage) =>
  `${instance.images.registry}/${instance.images.owner}/newgate-${name}:sha-${release.commit}@${release.digests[name]}`;

/** Résolveur récursif du mail (D-73) : DNSSEC, et aucune adresse privée dans une réponse publique. */
const unboundOf = (instance: Instance) => ({
  image: THIRD_PARTY_IMAGES.unbound,
  ...hardened('unbound', '96m', 50),
  restart: 'unless-stopped',
  // Utilisateur unbound de l'image.
  user: '101:102',
  command: ['-d', '-c', '/etc/unbound/unbound.conf'],
  volumes: ['./unbound.conf:/etc/unbound/unbound.conf:ro'],
  networks: { 'mail-out': { ipv4_address: unboundIp(instance) } },
  // Répond-il, et non résout-il : une coupure d'Internet ne doit pas empêcher Stalwart de démarrer.
  healthcheck: health(['CMD', 'drill', '@127.0.0.1', 'version.bind', 'CH', 'TXT']),
});

/**
 * Éditeur Office (D-84, D-85) : sans aucune capacité, sur le seul réseau office. Chaque document est
 * isolé par Landlock et seccomp. Les ERR du démarrage sont attendues : il essaie d'abord les
 * cloisonnements qui demandent des privilèges.
 */
const collaboraOf = (instance: Instance, host: string) => ({
  image: COLLABORA_IMAGE,
  ...hardened('collabora', instance.memory.collabora, 512),
  // Égal à mem_limit : pas d'échange sur disque en plus.
  memswap_limit: instance.memory.collabora,
  // Docker refuse plus de cœurs que l'hôte n'en a.
  cpus: 2,
  restart: 'unless-stopped',
  command: collaboraParams({
    appOrigin: `https://${instance.hosts.app}`,
    publicHost: host,
    wopiUrl: WOPI_URL,
    listen: 'any',
  }),
  // À l'utilisateur de l'image (1001) ; seuls les espaces des documents ont besoin d'exec. Ils
  // comptent dans la mémoire du conteneur.
  tmpfs: [
    '/tmp:uid=1001,gid=1001',
    '/opt/cool/child-roots:exec,uid=1001,gid=1001',
    '/opt/cool/cache:uid=1001,gid=1001',
  ],
  volumes: [
    {
      type: 'bind',
      source: `${instance.paths.secretsDir}/${OFFICE_PROOF_KEY_FILE}`,
      target: '/etc/coolwsd/proof_key',
      read_only: true,
      // Sans clé, Collabora ne signerait pas ses demandes et n'en dirait rien : mieux vaut échouer.
      bind: { create_host_path: false },
    },
  ],
  networks: ['office'],
  // Le contrôle de l'image sonde en TLS ; ici Collabora écoute en clair.
  healthcheck: {
    ...health(['CMD', '/usr/bin/coolwsd', '--probe', '--o:ssl.enable=false'], '60s'),
    timeout: '10s',
  },
});

/**
 * Analyse des contenus (D-88) : clamd sur le réseau interne scan, sans sortie, que le worker seul joint. Image
 * officielle sans root ni capacité, racine en lecture seule, un cœur ; ses temporaires (INSTREAM recopie tout le
 * flux avant de l'analyser) sont sur un volume disque vidé à chaque démarrage, jamais sauvegardé. Sa santé est
 * l'analyse d'un EICAR (canary.sh), jamais PING : après un rechargement raté des signatures il reste vivant sans
 * moteur, et seul un redémarrage le répare (scan-host.sh health, minuterie).
 */
const clamdOf = (instance: Instance) => ({
  image: CLAMAV_IMAGE,
  ...hardened('clamd', instance.memory.clamd, 100, true, false),
  // Égal à mem_limit : pas d'échange sur disque en plus.
  memswap_limit: instance.memory.clamd,
  cpus: 1,
  restart: 'unless-stopped',
  user: CLAMD_USER,
  entrypoint: [...CLAMD_ENTRYPOINT],
  volumes: [
    './clamd.conf:/etc/clamav/clamd.conf:ro',
    'clamav-db:/var/lib/clamav:ro',
    'clamd-tmp:/var/log/clamav',
    './canary.sh:/usr/local/bin/canary.sh:ro',
  ],
  networks: ['scan'],
  // Les signatures prennent une trentaine de secondes à charger, un rechargement autant : analyses en attente.
  healthcheck: {
    test: ['CMD', 'sh', '/usr/local/bin/canary.sh'],
    interval: '30s',
    timeout: '10s',
    retries: 4,
    start_period: '180s',
  },
});

/**
 * Signatures (D-88) : seul conteneur de la paire à sortir, par scan-out, en TCP 443 (le CDN n'a pas d'adresse
 * fixe) et DNS ; filtré sur l'hôte par scan-host.sh. Il écrit le volume que clamd lit en lecture seule. Quatre
 * vérifications par jour, sans second chargement des bases (TestDatabases no, freshclam.conf).
 */
const freshclamOf = (instance: Instance) => ({
  image: CLAMAV_IMAGE,
  ...hardened('freshclam', instance.memory.freshclam, 50),
  memswap_limit: instance.memory.freshclam,
  restart: 'unless-stopped',
  user: CLAMD_USER,
  entrypoint: ['freshclam'],
  command: [
    '--daemon',
    '--foreground',
    '--stdout',
    '--checks=4',
    '--config-file=/etc/clamav/freshclam.conf',
  ],
  volumes: ['./freshclam.conf:/etc/clamav/freshclam.conf:ro', 'clamav-db:/var/lib/clamav'],
  networks: { 'scan-out': { ipv4_address: freshclamIp(instance) } },
  // Le résolveur de l'hôte, quand l'instance en nomme un : le pare-feu n'ouvre le port 53 que vers lui.
  ...(instance.scanResolver === undefined ? {} : { dns: [instance.scanResolver] }),
  // Pas de port : vivant tant que son processus l'est.
  healthcheck: health(['CMD-SHELL', 'kill -0 1']),
});

/**
 * Archivage continu des journaux (D-82) : un message accepté sur le port 25 ne se perd pas avec la
 * journée. restore_command ne sert qu'à la restauration (recovery.signal, wal-backup.sh restore).
 */
const WAL_SETTINGS = [
  'archive_mode=on',
  'archive_timeout=300',
  'archive_command=sh /etc/newgate/wal-archive.sh %p %f',
  'restore_command=gunzip -c /wal/%f.gz > %p',
];

function composeOf(instance: Instance, release: Release) {
  const image = (name: NewgateImage) => newgateImage(instance, release, name);
  const stalwartImage = `${instance.images.registry}/${instance.images.owner}/newgate-stalwart:sha-${STALWART_PIN.commit}@${release.digests.stalwart}`;
  const modules = stackModules(instance).join(',');
  const officeNetwork = instance.hosts.office === undefined ? [] : ['office'];
  const content = contentOrigin(instance);
  const office = officeOrigin(instance);
  const stalwartConfigMount = './stalwart-config.json:/etc/stalwart/config.json:ro';
  const user = `${String(instance.uid)}:${String(instance.gid)}`;
  const data = instance.paths.data;
  const labels = traefikLabels(instance);
  const proxies = instance.trustedProxies.join(',');
  const s3 = { NEWGATE_S3_ENDPOINT: S3_ENDPOINT, NEWGATE_S3_BUCKET: BUCKET };
  const healthy = { condition: 'service_healthy' };
  const mail = instance.mail;
  const tlsMount = mail
    ? [`${instance.paths.secretsDir}/${MAIL_TLS_DIR}:${STALWART_TLS_DIR}:ro`]
    : [];
  const relayMount =
    mail?.outbound.mode === 'relay'
      ? [`${instance.paths.secretsDir}/${MAIL_RELAY_FILE}:${MAIL_RELAY_SECRET_PATH}:ro`]
      : [];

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
        ...(mail ? { command: ['postgres', ...WAL_SETTINGS.flatMap((s) => ['-c', s])] } : {}),
        volumes: [
          `${data}/postgres:/var/lib/postgresql`,
          ...(mail ? [`${data}/wal:/wal`, './wal-archive.sh:/etc/newgate/wal-archive.sh:ro'] : []),
        ],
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
          // Console d'administration coupée : Keycloak est joignable par proxy sans passer par Traefik.
          // L'API d'administration reste (kcadm, compte de service newgate-admin).
          KC_FEATURES_DISABLED: 'admin',
          JAVA_OPTS_KC_HEAP: '-XX:MaxRAMPercentage=65 -XX:InitialRAMPercentage=25',
        },
        volumes: ['./realm-newgate.json:/opt/keycloak/data/import/realm-newgate.json:ro'],
        // Jamais sur storage : SeaweedFS (filer, volumes) n'a pas d'authentification hors de l'API S3.
        networks: ['db', 'proxy'],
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
          NEWGATE_MODULES: modules,
          // Stalwart par le réseau groupware (D-60, D-69) ; la clé de signature est dans newgate-core.env.
          NEWGATE_STALWART_JMAP_URL: STALWART_URL,
          NEWGATE_STALWART_ISSUER: ISSUER_URL,
          NEWGATE_STALWART_ACCOUNT_DOMAIN: instance.hosts.dav,
          NEWGATE_DAV_URL: `https://${instance.hosts.dav}`,
          ...(instance.mail
            ? {
                NEWGATE_MAIL_DOMAINS: mailDomains(instance).join(','),
                // D-105 : qui peut créer des adresses, et celles que l'appli ne touche pas.
                NEWGATE_MAIL_OPEN_TO: instance.mail.openTo.join(','),
                NEWGATE_MAIL_MANAGED_ADDRESSES: Object.values(instance.mail.addresses)
                  .flat()
                  .map((address) => address.toLowerCase())
                  .join(','),
              }
            : {}),
          ...(content === null && office === null
            ? {}
            : { NEWGATE_APP_URL: `https://${instance.hosts.app}` }),
          ...(content === null ? {} : { NEWGATE_CONTENT_URL: content }),
          ...(office === null
            ? {}
            : {
                NEWGATE_OFFICE_PUBLIC_URL: office,
                NEWGATE_OFFICE_INTERNAL_URL: `http://${COLLABORA_ADDRESS}`,
                NEWGATE_OFFICE_WOPI_URL: WOPI_URL,
              }),
          ...s3,
        },
        networks: ['db', 'storage', 'proxy', 'groupware', ...officeNetwork],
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
        environment: {
          NEWGATE_LOG_LEVEL: 'info',
          NEWGATE_MODULES: modules,
          // Le rôle d'analyse ngw_drive est dans newgate-worker.env (D-89) ; clamd, lui, n'est pas un secret.
          NEWGATE_CLAMD_URL: CLAMD_URL,
          ...s3,
        },
        // scan : clamd seul y répond ; ni sortie, ni autre service (D-88).
        networks: ['db', 'storage', 'scan'],
        // Pas clamd : un clamd arrêté laisse les contenus en attente, il ne doit pas arrêter les effacements.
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
          ...(content === null ? {} : { NEWGATE_CONTENT_ORIGIN: content }),
          // « Mail » dans l'interface : l'origine de contenu seule ne le dit pas (visionneuse).
          ...(mail ? { NEWGATE_WEBMAIL: 'true' } : {}),
          // Seule origine admise à encadrer les pages de visionneuse (D-95) et l'éditeur (D-85).
          ...(content === null && office === null
            ? {}
            : { NEWGATE_APP_ORIGIN: `https://${instance.hosts.app}` }),
          ...(office === null
            ? {}
            : {
                NEWGATE_OFFICE_ORIGIN: office,
                NEWGATE_OFFICE_UPSTREAM: COLLABORA_ADDRESS,
                NEWGATE_OFFICE_RELAY_UPSTREAM: CORE_ADDRESS,
              }),
          // Caddy écrit ses données et sa configuration : dans /tmp, le reste étant en lecture seule.
          XDG_DATA_HOME: '/tmp/caddy',
          XDG_CONFIG_HOME: '/tmp/caddy',
        },
        networks: ['proxy', ...officeNetwork],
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
      ...(instance.hosts.office === undefined
        ? {}
        : { collabora: collaboraOf(instance, instance.hosts.office) }),
      clamd: clamdOf(instance),
      freshclam: freshclamOf(instance),
      // Émetteur statique des jetons dérivés (D-69) : découverte et clé publique, sur groupware seul.
      'stalwart-issuer': {
        image: image('core'),
        ...hardened('stalwart-issuer', '64m', 50),
        restart: 'unless-stopped',
        user,
        entrypoint: ['node', '-e', ISSUER_SCRIPT],
        environment: { ISSUER_URL, ISSUER_JWKS: '/issuer/jwks.json' },
        volumes: [`${secretPath(instance, 'newgate-stalwart-jwks.json')}:/issuer/jwks.json:ro`],
        networks: ['groupware'],
        healthcheck: health([
          'CMD',
          'node',
          '-e',
          "fetch('http://127.0.0.1:8080/jwks.json').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))",
        ]),
      },
      // Agenda et contacts (D-59, D-66) : une écoute HTTP, JMAP pour core, DAV routé par Traefik.
      stalwart: {
        image: stalwartImage,
        ...hardened('stalwart', instance.memory.stalwart, 500),
        restart: 'unless-stopped',
        // Au redémarrage de l'hôte, Docker relance les conteneurs sans suivre depends_on : Stalwart
        // attend son émetteur, qu'il ne lit qu'au démarrage (D-69, fait 10).
        entrypoint: [
          '/bin/sh',
          '-c',
          `until curl -fsS -o /dev/null ${ISSUER_URL}/jwks.json; do sleep 1; done; exec /usr/local/bin/stalwart --config /etc/stalwart/config.json`,
        ],
        env_file: envFile(instance, 'newgate-stalwart.env'),
        volumes: [stalwartConfigMount, ...tlsMount, ...relayMount],
        networks: {
          db: null,
          groupware: { aliases: [STALWART_GROUPWARE_ALIAS] },
          proxy: null,
          ...(mail ? { 'mail-out': { ipv4_address: stalwartOutIp(instance) } } : {}),
        },
        // Stalwart ne lit la découverte et les clés de l'émetteur qu'au démarrage (D-69).
        // Noms hors de la stack (politiques MTA-STS en HTTPS) : le DNS de Docker les demande à Unbound.
        ...(mail ? { dns: [unboundIp(instance)] } : {}),
        // Il ne juge la validation DNSSEC d'Unbound qu'au démarrage, lui aussi (fait 38).
        depends_on: {
          postgres: healthy,
          'stalwart-issuer': healthy,
          ...(mail ? { unbound: healthy } : {}),
        },
        labels: labels.stalwart,
        healthcheck: health(['CMD', 'curl', '-fsS', 'http://127.0.0.1:8080/healthz/live'], '60s'),
      },
      ...(mail ? { unbound: unboundOf(instance) } : {}),
      // Application du plan (D-66) par deploy.sh : mode récupération sur la boucle locale, administrateur
      // éphémère tiré par deploy.sh et passé par son environnement, jamais écrit.
      'stalwart-plan': {
        image: stalwartImage,
        ...hardened('stalwart-plan', instance.memory.stalwart, 500),
        profiles: ['setup'],
        restart: 'no',
        env_file: envFile(instance, 'newgate-stalwart.env'),
        environment: {
          STALWART_RECOVERY_MODE: '1',
          STALWART_RECOVERY_MODE_BIND: '127.0.0.1',
          STALWART_RECOVERY_MODE_PORT: String(STALWART_RECOVERY_PORT),
          STALWART_RECOVERY_ADMIN: null,
        },
        volumes: [
          stalwartConfigMount,
          './stalwart-plan.ndjson:/etc/stalwart/plan.ndjson:ro',
          ...tlsMount,
          ...relayMount,
        ],
        networks: ['db'],
        depends_on: { postgres: healthy },
        healthcheck: health([
          'CMD',
          'curl',
          '-fsS',
          `http://127.0.0.1:${String(STALWART_RECOVERY_PORT)}/healthz/live`,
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
      // core et Stalwart (avec son émetteur) : JMAP et jetons dérivés, jamais routé (D-66).
      groupware: { internal: true, ipam: { config: [{ subnet: instance.groupwareSubnet }] } },
      // Réseau dédié Traefik ↔ NewGate, créé interne sur le serveur et vérifié par deploy.sh (D-71) :
      // aucune autre stack n'y joint web, core, Keycloak ni Stalwart, et aucun n'a de sortie Internet.
      proxy: { external: true, name: instance.traefik.network },
      // Collabora, core et web (D-85) : ni Internet, ni Postgres, ni S3, ni les voisins du proxy.
      ...(office === null ? {} : { office: { internal: true } }),
      // clamd et le worker (D-88) : aucune sortie, aucun autre membre.
      scan: { internal: true },
      // freshclam seul (D-88) : IPv4, adresse fixe, TCP 443 et DNS, filtré sur l'hôte (scan-host.sh).
      'scan-out': {
        enable_ipv6: false,
        ipam: { config: [{ subnet: instance.scanOutSubnet }] },
        driver_opts: { 'com.docker.network.bridge.name': SCAN_OUT_BRIDGE },
      },
      // Seule sortie de la stack (D-73) : Stalwart et Unbound, IPv4, filtrée sur l'hôte (mail-host.sh).
      ...(mail
        ? {
            'mail-out': {
              enable_ipv6: false,
              ipam: { config: [{ subnet: instance.mailOutSubnet }] },
              driver_opts: { 'com.docker.network.bridge.name': MAIL_OUT_BRIDGE },
            },
          }
        : {}),
    },
    // Noms explicites : scan-host.sh lit le volume des signatures sans passer par compose. Ni l'un ni l'autre n'est
    // sous paths.data : la sauvegarde ne les prend pas (les signatures se retéléchargent, les temporaires se vident).
    volumes: {
      'clamav-db': { name: CLAMAV_DB_VOLUME },
      'clamd-tmp': { name: CLAMD_TMP_VOLUME },
    },
  };
}

/** Fichiers montés qu'un service ne lit qu'à sa première mise en service : le recréer n'y changerait rien. */
const NOT_REREAD: readonly string[] = ['realm-newgate.json'];

/**
 * Compose ne recrée pas un conteneur quand seul le contenu d'un fichier monté change : l'empreinte des fichiers
 * rendus qu'un service monte en fait partie, en étiquette.
 */
function fingerprinted(service: object, files: Readonly<Record<string, string>>): object {
  const { volumes, labels } = service as { volumes?: unknown[]; labels?: object };
  const mounted = (volumes ?? []).flatMap((volume) => {
    const name = typeof volume === 'string' ? /^\.\/([^:]+):/.exec(volume)?.[1] : undefined;
    return name === undefined || NOT_REREAD.includes(name) ? [] : [name];
  });
  if (mounted.length === 0) return service;
  const hash = createHash('sha256');
  for (const name of mounted) {
    const content = files[name];
    if (content === undefined) throw new Error(`fichier monté non rendu : ${name}`);
    hash.update(`${name}\0${content}\0`);
  }
  return {
    ...service,
    labels: { ...labels, 'newgate.config-sha256': hash.digest('hex') },
  };
}

/** compose.yaml, avec la date de figement en commentaire de chaque image. */
function renderCompose(
  instance: Instance,
  release: Release,
  date: string,
  files: Readonly<Record<string, string>>,
): string {
  const header = `# Stack NewGate, rendue par pnpm ops:stack pour le commit ${release.commit}.\n# Ne pas modifier à la main : refaire le rendu. Voir README.md.\n`;
  const compose = composeOf(instance, release);
  const services = Object.fromEntries(
    Object.entries(compose.services).map(([name, service]) => [
      name,
      fingerprinted(service, files),
    ]),
  );
  const body = stringify({ ...compose, services }, { lineWidth: 0 });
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
  templates: Templates,
): string {
  const content = contentOrigin(instance);
  const office = officeOrigin(instance);
  const values: Record<string, string> = {
    contentRow:
      content === null
        ? ''
        : `\n| \`${content}\` | aperçus des images et des PDF (\`/v/\` → \`web\`, \`/d\` → \`core\`)${
            instance.mail === undefined
              ? ''
              : ' ; messages et pièces jointes du webmail (`/m/` et `/a/` → `core`)'
          } ; isolé de l’interface, 404 sur tout autre chemin |`,
    officeRow:
      office === null
        ? ''
        : `\n| \`${office}\` | éditeur Office : chemins en liste blanche (\`web\` → Collabora) et \`/health\` |`,
    office: instance.hosts.office ?? '',
    officeClose:
      office === null
        ? ''
        : ' Avec l’éditeur Office, faire d’abord fermer les documents et attendre une minute : `deploy.sh` recrée des services.',
    content: instance.hosts.content ?? '',
    date,
    commit: release.commit,
    app: instance.hosts.app,
    auth: instance.hosts.auth,
    dav: instance.hosts.dav,
    entrypoint: instance.traefik.entrypoint,
    tlsOptions: instance.traefik.tlsOptions,
    data: instance.paths.data,
    secretsDir: instance.paths.secretsDir,
    uid: String(instance.uid),
    gid: String(instance.gid),
    clamdMemory: instance.memory.clamd,
    freshclamMemory: instance.memory.freshclam,
    scanOutSubnet: instance.scanOutSubnet,
    scanResolver: instance.scanResolver ?? '(aucun : résolveur de l\u2019hôte en bouclage)',
    sourceUrl: instance.sourceUrl,
    mailHost: instance.hosts.mail ?? '',
    autoconfigHosts: autoconfigHosts(instance)
      .map((h) => `\`${h}\``)
      .join(', '),
    acmeFile: instance.traefik.acmeFile ?? '',
    smtpEntrypoint: instance.traefik.mailEntrypoints.smtp,
    imapsEntrypoint: instance.traefik.mailEntrypoints.imaps,
    submissionsEntrypoint: instance.traefik.mailEntrypoints.submissions,
    submissionEntrypoint: instance.traefik.mailEntrypoints.submission,
  };
  const mailSection = instance.mail ? `${templates.readmeMail.trim()}\n\n` : '';
  const officeSection = instance.hosts.office ? `${templates.readmeOffice.trim()}\n\n` : '';
  const viewerSection = content === null ? '' : `${templates.readmeViewer.trim()}\n\n`;
  const template = templates.readme
    .replace('{{mailSection}}', () => mailSection)
    .replace('{{officeSection}}', () => officeSection)
    .replace('{{viewerSection}}', () => viewerSection);
  return template.replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

/** Fichiers propres au mail : résolveur, et la part de l'hôte (pare-feu, certificat). */
function mailFiles(
  instance: Instance,
  release: Release,
  templates: Templates,
): Record<MailStackFile, string> {
  // Nom du MX, et celui que les clients joignent (hosts.dav) : Stalwart présente un seul certificat.
  const hosts = [instance.hosts.mail ?? '', instance.hosts.dav].join(' ');
  return {
    'unbound.conf': renderUnboundConf(templates.unbound, instance.mailOutSubnet),
    'mail-firewall.nft': renderMailFirewall(instance, templates.mailFirewall),
    'mail-cert.mjs': templates.mailCert,
    'wal-archive.sh': templates.walArchive,
    'wal-backup.sh': templates.walBackup
      .replaceAll('__NEWGATE_DATA_DIR__', instance.paths.data)
      .replaceAll('__NEWGATE_SECRETS_DIR__', instance.paths.secretsDir),
    'mail-host.sh': templates.mailHost
      .replaceAll('__NEWGATE_ACME_FILE__', instance.traefik.acmeFile ?? '')
      .replaceAll('__NEWGATE_MAIL_TLS_DIR__', `${instance.paths.secretsDir}/${MAIL_TLS_DIR}`)
      .replaceAll('__NEWGATE_CORE_IMAGE__', newgateImage(instance, release, 'core'))
      .replaceAll('__NEWGATE_MAIL_CERT_HOSTS__', hosts)
      .replaceAll('__NEWGATE_MAIL_SPACE_ALERT_GB__', String(instance.mail?.spaceAlertGb ?? '')),
  };
}

/** Fichiers de toute stack, puis ceux d'une instance avec mail. */
export type StackFile =
  | 'compose.yaml'
  | 'README.md'
  | 'deploy.sh'
  | 'secrets.sh'
  | 'account.sh'
  | 'realm-newgate.json'
  | 'stalwart-config.json'
  | 'stalwart-plan.ndjson'
  | 'mail-addresses.json'
  | 'clamd.conf'
  | 'freshclam.conf'
  | 'canary.sh'
  | 'scan-host.sh'
  | 'scan-firewall.nft';
export type MailStackFile =
  | 'unbound.conf'
  | 'mail-firewall.nft'
  | 'mail-host.sh'
  | 'mail-cert.mjs'
  | 'wal-archive.sh'
  | 'wal-backup.sh';

export function renderStack(
  instance: Instance,
  release: Release,
  date: string,
  templates: Templates,
): Record<StackFile, string> & Partial<Record<MailStackFile, string>> {
  const rendered = {
    ...(instance.mail ? mailFiles(instance, release, templates) : {}),
    'README.md': renderReadme(instance, release, date, templates),
    'deploy.sh': templates.deploy
      .replaceAll('__NEWGATE_COMMIT__', release.commit)
      .replaceAll('__NEWGATE_SECRETS_DIR__', instance.paths.secretsDir)
      .replaceAll('__NEWGATE_MAIL__', instance.mail ? 'yes' : 'no')
      .replaceAll(
        '__NEWGATE_OFFICE_PROOF_KEY__',
        instance.hosts.office ? `${instance.paths.secretsDir}/${OFFICE_PROOF_KEY_FILE}` : '',
      )
      .replaceAll('__NEWGATE_WAL_DIR__', `${instance.paths.data}/wal`)
      .replaceAll('__NEWGATE_OWNER__', `${String(instance.uid)}:${String(instance.gid)}`)
      .replaceAll(
        '__NEWGATE_MAIL_RELAY_FILE__',
        instance.mail?.outbound.mode === 'relay'
          ? `${instance.paths.secretsDir}/${MAIL_RELAY_FILE}`
          : '',
      )
      .replaceAll('__NEWGATE_CLAMD_MEMORY_MB__', String(memoryMb(instance.memory.clamd)))
      .replaceAll('__NEWGATE_PROXY_NETWORK__', instance.traefik.network)
      .replaceAll(
        '__NEWGATE_TRUSTED_PROXIES__',
        instance.trustedProxies.map((cidr) => cidr.replace(/\/32$/, '')).join(' '),
      ),
    'secrets.sh': renderSecretsScript(instance),
    'account.sh': templates.account,
    'realm-newgate.json': renderRealm(instance, templates),
    'stalwart-config.json': stalwartConfig(),
    'stalwart-plan.ndjson': stalwartPlan(instance),
    'mail-addresses.json': renderMailAddresses(instance),
    'clamd.conf': templates.clamdConf,
    'freshclam.conf': templates.freshclamConf,
    'canary.sh': templates.canary,
    'scan-host.sh': templates.scanHost
      .replaceAll('__NEWGATE_CLAMAV_IMAGE__', CLAMAV_IMAGE)
      .replaceAll('__NEWGATE_CLAMAV_DB_VOLUME__', CLAMAV_DB_VOLUME)
      .replaceAll('__NEWGATE_SECRETS_DIR__', instance.paths.secretsDir),
    'scan-firewall.nft': renderScanFirewall(instance, templates.scanFirewall),
  };
  return { ...rendered, 'compose.yaml': renderCompose(instance, release, date, rendered) };
}
