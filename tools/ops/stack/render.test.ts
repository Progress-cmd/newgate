// Rendu de la stack (D-53) : compose.yaml au modèle /srv/stacks, sans secret ni port publié.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { COLLABORA_IMAGE, collaboraParams } from '../../devstack/office.ts';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance, withContent, withOffice } from './fixtures.ts';
import { loadTemplates, renderStack } from './render.ts';
import { SECRET_FILES } from './secrets.ts';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const DIGESTS = {
  core: `sha256:${'a'.repeat(64)}`,
  worker: `sha256:${'b'.repeat(64)}`,
  web: `sha256:${'c'.repeat(64)}`,
  stalwart: `sha256:${'d'.repeat(64)}`,
};
const instance = parseInstance(exampleInstance());
const files = renderStack(
  instance,
  { commit: COMMIT, digests: DIGESTS },
  '2026-12-08',
  loadTemplates(),
);

interface Service {
  depends_on?: Record<string, { condition: string }>;
  image: string;
  container_name?: string;
  restart?: string;
  mem_limit?: string;
  pids_limit?: number;
  security_opt?: string[];
  cap_drop?: string[];
  logging?: { driver: string; options: Record<string, string> };
  read_only?: boolean;
  user?: string;
  healthcheck?: { test: string[]; start_period?: string };
  env_file?: string[];
  environment?: Record<string, string>;
  volumes?: string[];
  networks?: string[] | Record<string, { aliases?: string[] } | null>;
  labels?: Record<string, string>;
  profiles?: string[];
  command?: string[];
  ports?: unknown;
  network_mode?: unknown;
  privileged?: unknown;
}
const compose = parse(files['compose.yaml']) as {
  services: Record<string, Service>;
  networks: Record<string, { external?: boolean; internal?: boolean; name?: string }>;
};
const services = Object.entries(compose.services);
const running = services.filter(([, s]) => s.profiles === undefined);

describe('compose.yaml', () => {
  it('pins NewGate images to the verified digest of the commit, with the date', () => {
    for (const name of ['core', 'worker', 'web'] as const) {
      expect(compose.services[name]?.image).toBe(
        `ghcr.io/example/newgate-${name}:sha-${COMMIT}@${DIGESTS[name]}`,
      );
    }
    expect(compose.services.admin?.image).toBe(compose.services.core?.image);
    const lines = files['compose.yaml'].split('\n').filter((l) => l.includes('image: ghcr.io'));
    // core, worker, web, admin et l'émetteur (image core), stalwart et son conteneur de plan.
    expect(lines).toHaveLength(7);
    for (const line of lines) expect(line).toMatch(/ {2}# figé le 2026-12-08, cosign vérifié$/);
  });

  it('pins third-party images by digest, with the official postgres image', () => {
    for (const name of ['postgres', 'keycloak', 'seaweedfs']) {
      expect(compose.services[name]?.image).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    }
    expect(compose.services.postgres?.image).toMatch(/^postgres:/);
    const lines = files['compose.yaml'].split('\n').filter((l) => /^\s+image: /.test(l));
    for (const line of lines) expect(line).toMatch(/# figé le 2026-12-08/);
  });

  it('publishes no port and gives no host access', () => {
    for (const [, s] of services) {
      expect(s.ports).toBeUndefined();
      expect(s.network_mode).toBeUndefined();
      expect(s.privileged).toBeUndefined();
    }
    expect(files['compose.yaml']).not.toMatch(/ports:|network_mode|privileged|docker\.sock/);
  });

  it('hardens every service', () => {
    for (const [name, s] of services) {
      expect(s.container_name, name).toBe(`newgate-${name}`);
      expect(s.mem_limit, name).toMatch(/^[1-9][0-9]*[mg]$/);
      expect(s.pids_limit, name).toBeGreaterThan(0);
      expect(s.security_opt, name).toContain('no-new-privileges:true');
      expect(s.cap_drop, name).toEqual(['ALL']);
    }
    for (const [name, s] of running) {
      expect(s.restart, name).toBe('unless-stopped');
      expect(s.healthcheck, name).toBeDefined();
    }
    for (const name of ['web', 'core', 'worker', 'keycloak', 'postgres', 'seaweedfs'] as const) {
      expect(compose.services[name]?.mem_limit).toBe(instance.memory[name]);
    }
    for (const name of ['web', 'core', 'worker', 'postgres', 'seaweedfs', 'admin']) {
      expect(compose.services[name]?.read_only, name).toBe(true);
    }
    for (const name of ['postgres', 'seaweedfs']) {
      expect(compose.services[name]?.user).toBe(`${String(instance.uid)}:${String(instance.gid)}`);
    }
  });

  it('bounds the log of every service of every instance: looping refusals must not fill the disk', () => {
    const withMail = renderStack(
      parseInstance(exampleMailInstance({ domains: { primary: 'example.org' } })),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      loadTemplates(),
    );
    const mailServices = (parse(withMail['compose.yaml']) as typeof compose).services;
    for (const [name, s] of [...services, ...Object.entries(mailServices)]) {
      // 10 Mio par fichier (« m » de Docker), trois fichiers.
      expect(s.logging, name).toEqual({
        driver: 'json-file',
        options: { 'max-size': '10m', 'max-file': '3' },
      });
    }
  });

  it('gives each service its own secrets file, and the admin secrets only to admin', () => {
    const dir = instance.paths.secretsDir;
    expect(compose.services.core?.env_file).toEqual([`${dir}/newgate-core.env`]);
    expect(compose.services.worker?.env_file).toEqual([`${dir}/newgate-worker.env`]);
    expect(compose.services.keycloak?.env_file).toEqual([`${dir}/newgate-keycloak.env`]);
    expect(compose.services.postgres?.env_file).toEqual([`${dir}/newgate-postgres.env`]);
    expect(compose.services.admin?.env_file).toEqual([`${dir}/newgate-admin.env`]);
    expect(compose.services.admin?.profiles).toEqual(['admin']);
    expect(compose.services.web?.env_file).toBeUndefined();
    expect(compose.services.seaweedfs?.env_file).toBeUndefined();
    const all = services.flatMap(([, s]) => s.env_file ?? []);
    expect(all.filter((f) => f.endsWith('newgate-admin.env'))).toHaveLength(1);
    for (const file of all) expect(Object.keys(SECRET_FILES)).toContain(file.slice(dir.length + 1));
  });

  it('mounts data only under paths.data, and secrets read-only', () => {
    for (const [name, s] of services) {
      for (const volume of s.volumes ?? []) {
        const [source] = volume.split(':');
        const allowed =
          source?.startsWith(`${instance.paths.data}/`) === true ||
          volume ===
            `${instance.paths.secretsDir}/newgate-seaweedfs-s3.json:/etc/seaweedfs/s3.json:ro` ||
          volume === './realm-newgate.json:/opt/keycloak/data/import/realm-newgate.json:ro' ||
          volume ===
            `${instance.paths.secretsDir}/newgate-stalwart-jwks.json:/issuer/jwks.json:ro` ||
          volume === './stalwart-config.json:/etc/stalwart/config.json:ro' ||
          volume === './stalwart-plan.ndjson:/etc/stalwart/plan.ndjson:ro' ||
          // Antivirus (D-88) : réglages et sonde de la stack, volumes nommés hors de paths.data.
          [
            './clamd.conf:/etc/clamav/clamd.conf:ro',
            './canary.sh:/usr/local/bin/canary.sh:ro',
            './freshclam.conf:/etc/clamav/freshclam.conf:ro',
            'clamav-db:/var/lib/clamav:ro',
            'clamav-db:/var/lib/clamav',
            'clamd-tmp:/var/log/clamav',
          ].includes(volume);
        expect(allowed, `${name} : ${volume}`).toBe(true);
      }
    }
    expect(compose.services.postgres?.volumes).toEqual([
      `${instance.paths.data}/postgres:/var/lib/postgresql`,
    ]);
  });

  it('splits internal networks: Keycloak never reaches the storage, nothing internal is routed', () => {
    expect(compose.networks.db).toMatchObject({ internal: true });
    expect(compose.networks.storage).toMatchObject({ internal: true });
    // Réseau dédié Traefik ↔ NewGate, créé interne sur le serveur (D-71) : jamais le réseau partagé.
    expect(compose.networks.proxy).toEqual({ external: true, name: instance.traefik.network });
    expect(compose.networks).not.toHaveProperty('edge');
    expect(compose.services.postgres?.networks).toEqual(['db']);
    expect(compose.services.seaweedfs?.networks).toEqual(['storage']);
    expect(compose.services.keycloak?.networks).toEqual(['db', 'proxy']);
    expect(compose.services.core?.networks).toEqual(['db', 'storage', 'proxy', 'groupware']);
    expect(compose.services.worker?.networks).toEqual(['db', 'storage', 'scan']);
    expect(compose.services.admin?.networks).toEqual(['db', 'storage']);
    expect(compose.services.web?.networks).toEqual(['proxy']);
    const keycloak = new Set(compose.services.keycloak?.networks as string[]);
    const seaweedfs = compose.services.seaweedfs?.networks as string[];
    expect(seaweedfs.some((n) => keycloak.has(n))).toBe(false);
  });

  it('holds no secret value', () => {
    // secrets.sh ne contient que des références ($VAR) : il tire les valeurs sur le serveur.
    const text = Object.entries(files)
      .filter(([name]) => name !== 'secrets.sh')
      .map(([, content]) => content)
      .join('\n');
    expect(text).not.toMatch(/PASSWORD\s*[:=]\s*\S|SECRET[A-Z_]*\s*[:=]\s*[^$\s]/);
    for (const [, s] of services) {
      for (const [key, value] of Object.entries(s.environment ?? {})) {
        expect(`${key}=${value}`).not.toMatch(/pass|secret|postgres:\/\/[^@]*:[^@]*@/i);
      }
    }
  });

  it('starts core after Keycloak, discovering it on the internal network', () => {
    expect(compose.services.core?.depends_on).toMatchObject({
      keycloak: { condition: 'service_healthy' },
    });
    expect(compose.services.core?.environment?.NEWGATE_OIDC_DISCOVERY_BASE).toBe(
      'http://newgate-keycloak:8080/realms/newgate',
    );
    expect(compose.services.keycloak?.environment).toMatchObject({
      KC_HOSTNAME_BACKCHANNEL_DYNAMIC: 'true',
      KC_DB_POOL_MAX_SIZE: '20',
    });
  });

  it('reaches services by their container name, never by a service name a neighbour on edge could take', () => {
    // edge est partagé avec les autres stacks : un voisin nommé « keycloak » ou « postgres » y
    // répondrait au nom court. container_name est unique sur l'hôte ; un alias n'est admis que sur un
    // réseau interne de la stack, où aucun voisin n'entre.
    const names = new Set(running.map(([, s]) => s.container_name));
    for (const [, s] of running) {
      if (Array.isArray(s.networks) || s.networks === undefined) continue;
      for (const [network, options] of Object.entries(s.networks)) {
        const aliases = options?.aliases ?? [];
        if (aliases.length === 0) continue;
        expect(compose.networks[network]?.internal, network).toBe(true);
        for (const alias of aliases) names.add(alias);
      }
    }
    const text = Object.values(files).join('\n');
    expect(text).not.toMatch(/(?:\/\/|@)(?:postgres|keycloak|seaweedfs|core|web|worker)(?::\d|\/)/);
    const hosts = [...text.matchAll(/(?:\/\/|@)(newgate-[a-z-]+):\d+/g)].map((m) => m[1]);
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(names).toContain(host);
  });

  it('lets the server backup dump Postgres through its local socket', () => {
    // pg_dumpall par docker exec, sans mot de passe : socket locale en trust, réseau en SCRAM.
    expect(compose.services.postgres?.environment?.POSTGRES_INITDB_ARGS).toBe(
      '--auth-host=scram-sha-256',
    );
  });

  it('reports SeaweedFS healthy only once its master is elected and a volume server joined', () => {
    // L'élection du maître peut prendre près de 2 minutes : avant, S3 répond mais n'écrit rien.
    const probe = compose.services.seaweedfs?.healthcheck?.test.join(' ') ?? '';
    expect(probe).toContain('/cluster/status');
    expect(probe).toContain('"IsLeader":true');
    expect(probe).toContain('/dir/status');
    expect(probe).toContain('/healthz');
    expect(compose.services.seaweedfs?.healthcheck).toMatchObject({ start_period: '180s' });
  });

  it('exposes only the S3 API of SeaweedFS, the other components on loopback', () => {
    expect(compose.services.seaweedfs?.command).toEqual(
      expect.arrayContaining([
        '-ip=127.0.0.1',
        '-ip.bind=127.0.0.1',
        '-s3.ip.bind=0.0.0.0',
        '-s3.port.iceberg=0',
        '-s3.port.lance=0',
      ]),
    );
    expect(compose.services.seaweedfs?.command).not.toContain('-ip.bind=0.0.0.0');
  });

  it('configures core behind the proxy, and Keycloak for production', () => {
    expect(compose.services.core?.environment?.NEWGATE_TRUSTED_PROXIES).toBe('10.213.78.2/32');
    expect(compose.services.core?.environment?.NEWGATE_OIDC_ISSUER).toBe(
      'https://newgate-auth.example.org/realms/newgate',
    );
    const kc = compose.services.keycloak;
    expect(kc?.command?.[0]).toBe('start');
    expect(kc?.environment).toMatchObject({
      KC_HOSTNAME: 'https://newgate-auth.example.org',
      KC_PROXY_HEADERS: 'xforwarded',
      KC_PROXY_TRUSTED_ADDRESSES: '10.213.78.2/32',
    });
    expect(kc?.environment?.JAVA_OPTS_KC_HEAP).toMatch(/MaxRAMPercentage=\d+/);
    expect(kc?.healthcheck).toMatchObject({ start_period: '300s' });
    // Keycloak se dit prêt avant la fin de son démarrage (import du realm, réponses 503) : la sonde
    // vérifie que la découverte du realm répond 200, comme core la lira.
    expect(kc?.healthcheck?.test.join(' ')).toContain(
      'GET /realms/newgate/.well-known/openid-configuration',
    );
    expect(kc?.healthcheck?.test.join(' ')).toContain('200');
    // Caddy veut écrire ses données : dans /tmp, le reste du système de fichiers étant en lecture seule.
    expect(compose.services.web?.environment).toMatchObject({
      XDG_DATA_HOME: '/tmp/caddy',
      XDG_CONFIG_HOME: '/tmp/caddy',
    });
    expect(kc?.environment?.KC_BOOTSTRAP_ADMIN_USERNAME).toBeUndefined();
    // Console d'administration coupée : joignable par le réseau proxy sans passer par Traefik sinon.
    expect(kc?.environment?.KC_FEATURES_DISABLED).toBe('admin');
    expect(compose.services.web?.environment).toMatchObject({
      NEWGATE_OIDC_ISSUER: 'https://newgate-auth.example.org/realms/newgate',
      NEWGATE_OIDC_ORIGIN: 'https://newgate-auth.example.org',
      NEWGATE_SOURCE_URL: instance.sourceUrl,
    });
  });
});

describe('Traefik routers (profile traefik)', () => {
  const labels = (name: string) => compose.services[name]?.labels ?? {};

  it('routes /api to core without access logs, the rest of app to web', () => {
    expect(labels('core')).toMatchObject({
      'traefik.enable': 'true',
      'traefik.docker.network': 'newgate-proxy',
      'traefik.http.routers.newgate-api.rule':
        'Host(`newgate.example.org`) && (PathPrefix(`/api/`) || Path(`/health/ready`))',
      'traefik.http.routers.newgate-api.observability.accessLogs': 'false',
      'traefik.http.services.newgate-api.loadbalancer.server.port': '3000',
    });
    expect(labels('web')).toMatchObject({
      'traefik.http.routers.newgate-web.rule': 'Host(`newgate.example.org`)',
      'traefik.http.services.newgate-web.loadbalancer.server.port': '8080',
    });
  });

  it('serves only the newgate realm and its resources on the auth host', () => {
    const rule = labels('keycloak')['traefik.http.routers.newgate-auth.rule'];
    expect(rule).toBe(
      'Host(`newgate-auth.example.org`) && (PathPrefix(`/realms/newgate/`) || PathPrefix(`/resources/`))',
    );
  });

  it('puts every router on the entrypoint, with TLS, TLS 1.3 options and HSTS', () => {
    // Chaque conteneur définit son propre middleware : un web recréé ne fait pas tomber l'API.
    for (const [service, router] of [
      ['core', 'newgate-api'],
      ['web', 'newgate-web'],
      ['keycloak', 'newgate-auth'],
    ] as const) {
      expect(labels(service)).toMatchObject({
        [`traefik.http.routers.${router}.entrypoints`]: 'private',
        [`traefik.http.routers.${router}.tls`]: 'true',
        [`traefik.http.routers.${router}.tls.options`]: 'tls13@file',
        [`traefik.http.routers.${router}.middlewares`]: `${router}-hsts@docker`,
        [`traefik.http.middlewares.${router}-hsts.headers.stsSeconds`]: '15552000',
      });
    }
    for (const name of ['postgres', 'seaweedfs', 'worker', 'admin']) {
      expect(labels(name)['traefik.enable'] ?? 'false').toBe('false');
    }
  });
});

describe('content origin (D-77)', () => {
  const withMail = renderStack(
    parseInstance(exampleMailInstance({ domains: { primary: 'example.org' } })),
    { commit: COMMIT, digests: DIGESTS },
    '2026-12-08',
    loadTemplates(),
  );
  const mailServices = (parse(withMail['compose.yaml']) as typeof compose).services;

  it('routes previews, messages and attachments to core on the content host, without access logs', () => {
    expect(mailServices.core?.labels).toMatchObject({
      'traefik.http.routers.newgate-content.rule':
        'Host(`newgate-content.example.org`) && (Path(`/d`) || PathPrefix(`/m/`) || PathPrefix(`/a/`))',
      'traefik.http.routers.newgate-content.entrypoints': 'private',
      'traefik.http.routers.newgate-content.tls.options': 'tls13@file',
      'traefik.http.routers.newgate-content.middlewares':
        'newgate-content-hsts@docker,newgate-content-rate@docker',
      'traefik.http.routers.newgate-content.observability.accessLogs': 'false',
      'traefik.http.services.newgate-content.loadbalancer.server.port': '3000',
    });
    const others = Object.entries(mailServices).filter(([name]) => name !== 'core');
    expect(JSON.stringify(others.map(([, s]) => s.labels))).not.toContain(
      'routers.newgate-content.',
    );
  });

  it('gives core both origins and web the content origin', () => {
    expect(mailServices.core?.environment).toMatchObject({
      NEWGATE_APP_URL: 'https://newgate.example.org',
      NEWGATE_CONTENT_URL: 'https://newgate-content.example.org',
    });
    expect(mailServices.web?.environment).toMatchObject({
      NEWGATE_CONTENT_ORIGIN: 'https://newgate-content.example.org',
    });
    expect(withMail['README.md']).toContain('| `https://newgate-content.example.org` |');
  });

  it('documents the host part of the mail in the README, only with mail (D-82)', () => {
    const readme = withMail['README.md'];
    expect(readme).toContain('sudo ./mail-host.sh install');
    expect(readme).toContain('`newgate-mail.example.org`');
    expect(readme).toContain('/newgate-stalwart-tls/');
    expect(readme).not.toMatch(/\{\{|\}\}/);
    expect(files['README.md']).not.toContain('mail-host.sh');
  });

  it('leaves an instance without mail unchanged', () => {
    expect(Object.values(files).join('\n')).not.toMatch(
      /newgate-content|NEWGATE_CONTENT|NEWGATE_APP_URL/,
    );
  });
});

describe('preview viewer (D-94, D-95)', () => {
  const render = (raw: Record<string, unknown>) => {
    const out = renderStack(
      parseInstance(raw),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      loadTemplates(),
    );
    return { out, compose: parse(out['compose.yaml']) as typeof compose };
  };
  const preview = render(withContent());
  const mail = exampleMailInstance({ domains: { primary: 'example.org' } });
  const withViewer = {
    'without mail': preview,
    'with the office editor': render(withOffice(withContent())),
    'with mail': render(mail),
    // Le cas de l'instance en service.
    'with mail and the office editor': render(withOffice(mail)),
  };
  const labelsOf = (rendered: typeof preview) =>
    Object.assign(
      {},
      ...Object.values(rendered.compose.services).map((s) => s.labels ?? {}),
    ) as Record<string, string>;
  /** Routeurs HTTP dont la règle nomme cet hôte : [nom, règle, port du service]. */
  const routersOf = (rendered: typeof preview, host: string) => {
    const labels = labelsOf(rendered);
    return Object.entries(labels)
      .filter(([key, value]) => key.endsWith('.rule') && value.includes(`Host(\`${host}\`)`))
      .map(([key, rule]) => {
        const name = key.split('.')[3] ?? '';
        return [name, rule, labels[`traefik.http.services.${name}.loadbalancer.server.port`]];
      })
      .sort();
  };

  it('sends /d to core and /v/ to port 8082 of web, and nothing else on the content host', () => {
    const host = 'newgate-content.example.org';
    for (const name of ['without mail', 'with the office editor'] as const) {
      expect(routersOf(withViewer[name], host), name).toEqual([
        ['newgate-content', `Host(\`${host}\`) && Path(\`/d\`)`, '3000'],
        ['newgate-viewer', `Host(\`${host}\`) && PathPrefix(\`/v/\`)`, '8082'],
      ]);
    }
    for (const name of ['with mail', 'with mail and the office editor'] as const) {
      expect(routersOf(withViewer[name], host), name).toEqual([
        [
          'newgate-content',
          `Host(\`${host}\`) && (Path(\`/d\`) || PathPrefix(\`/m/\`) || PathPrefix(\`/a/\`))`,
          '3000',
        ],
        ['newgate-viewer', `Host(\`${host}\`) && PathPrefix(\`/v/\`)`, '8082'],
      ]);
    }
    for (const [name, rendered] of Object.entries(withViewer)) {
      expect(rendered.compose.services.core?.labels, name).toHaveProperty([
        'traefik.http.routers.newgate-content.rule',
      ]);
      expect(rendered.compose.services.web?.labels, name).toHaveProperty([
        'traefik.http.routers.newgate-viewer.rule',
      ]);
    }
  });

  it('never reaches port 8082 from the host of the application', () => {
    for (const [name, rendered] of Object.entries(withViewer)) {
      for (const [router, , port] of routersOf(rendered, 'newgate.example.org')) {
        expect(port, `${name} : ${String(router)}`).not.toBe('8082');
      }
    }
  });

  it('keeps both routers private, without access logs nor traces', () => {
    for (const rendered of Object.values(withViewer)) {
      for (const router of ['newgate-content', 'newgate-viewer']) {
        expect(labelsOf(rendered)).toMatchObject({
          [`traefik.http.routers.${router}.entrypoints`]: 'private',
          [`traefik.http.routers.${router}.tls`]: 'true',
          [`traefik.http.routers.${router}.tls.options`]: 'tls13@file',
          [`traefik.http.routers.${router}.observability.accessLogs`]: 'false',
          [`traefik.http.routers.${router}.observability.tracing`]: 'false',
          [`traefik.http.middlewares.${router}-hsts.headers.stsSeconds`]: '15552000',
        });
      }
    }
  });

  it('limits each address, above what one ticket and core allow', () => {
    for (const rendered of Object.values(withViewer)) {
      const labels = labelsOf(rendered);
      expect(labels).toMatchObject({
        'traefik.http.routers.newgate-content.middlewares':
          'newgate-content-hsts@docker,newgate-content-rate@docker',
        'traefik.http.routers.newgate-viewer.middlewares':
          'newgate-viewer-hsts@docker,newgate-viewer-rate@docker,newgate-viewer-inflight@docker',
        'traefik.http.middlewares.newgate-content-rate.ratelimit.average': '20',
        'traefik.http.middlewares.newgate-content-rate.ratelimit.burst': '1200',
        'traefik.http.middlewares.newgate-viewer-rate.ratelimit.average': '20',
        'traefik.http.middlewares.newgate-viewer-rate.ratelimit.burst': '300',
      });
      // /v/ est du statique que rien d'autre ne borne : le seau du débit est oublié après 2 s sans
      // demande (Traefik), des salves passeraient sans plafond de demandes simultanées.
      expect(labels).toMatchObject({
        'traefik.http.middlewares.newgate-viewer-inflight.inflightreq.amount': '64',
        'traefik.http.middlewares.newgate-viewer-inflight.inflightreq.sourcecriterion.ipstrategy.depth':
          '0',
      });
      // IPv6 : un abonné a tout un /64, il compte pour une seule adresse.
      for (const limit of [
        'newgate-content-rate.ratelimit',
        'newgate-viewer-rate.ratelimit',
        'newgate-viewer-inflight.inflightreq',
      ]) {
        const key = `traefik.http.middlewares.${limit}.sourcecriterion.ipstrategy.ipv6subnet`;
        expect(labels[key], limit).toBe('64');
      }
      // Pas de plafond de demandes simultanées vers core : il a le sien (16 aperçus, D-95).
      expect(Object.keys(labels).filter((k) => /newgate-content.*inflight/.test(k))).toEqual([]);
    }
    // Un ticket permet 512 lectures (drive), chacune précédée au pire d'une requête préalable ; core
    // admet 1200 demandes par minute et par adresse. Le proxy ne refuse pas avant eux : son 429 n'a pas
    // les en-têtes CORS, la page ne pourrait pas le lire.
    const burst = Number(
      labelsOf(preview)['traefik.http.middlewares.newgate-content-rate.ratelimit.burst'],
    );
    expect(burst).toBeGreaterThanOrEqual(2 * 512);
    expect(burst).toBeGreaterThanOrEqual(1200);
  });

  it('gives core the content origin and web the two origins, with or without mail or editor', () => {
    for (const [name, rendered] of Object.entries(withViewer)) {
      expect(rendered.compose.services.core?.environment, name).toMatchObject({
        NEWGATE_APP_URL: 'https://newgate.example.org',
        NEWGATE_CONTENT_URL: 'https://newgate-content.example.org',
      });
      expect(rendered.compose.services.web?.environment, name).toMatchObject({
        NEWGATE_APP_ORIGIN: 'https://newgate.example.org',
        NEWGATE_CONTENT_ORIGIN: 'https://newgate-content.example.org',
      });
    }
    expect(preview.compose.services.core?.environment?.NEWGATE_MODULES).not.toContain('email');
  });

  it('adds nothing else: no port, no network, same health check, other services unchanged', () => {
    const { services: before, networks } = compose;
    const after = preview.compose.services;
    expect(preview.compose.networks).toEqual(networks);
    for (const [name, service] of Object.entries(before)) {
      if (name === 'core' || name === 'web') continue;
      expect(after[name], name).toEqual(service);
    }
    for (const name of ['core', 'web']) {
      const { labels, environment, ...rest } = after[name] ?? { image: '' };
      const {
        labels: oldLabels,
        environment: oldEnvironment,
        ...old
      } = before[name] ?? { image: '' };
      expect(rest, name).toEqual(old);
      expect(labels, name).toMatchObject(oldLabels ?? {});
      expect(environment, name).toMatchObject(oldEnvironment ?? {});
    }
    // Le contrôle de santé reste sur 8080 : le même Caddy sert les deux ports, ou ne démarre pas.
    expect(after.web?.healthcheck?.test.at(-1)).toBe('http://127.0.0.1:8080/config.json');
  });

  it('documents the previews and their rollback in the README, only with a content host', () => {
    const readme = preview.out['README.md'];
    expect(readme).toContain('| `https://newgate-content.example.org` | aperçus');
    expect(readme).toContain('## Aperçus');
    expect(readme).toContain('https://newgate-content.example.org/v/pdf.html');
    expect(readme).toContain('retirer `hosts.content`');
    // Retour arrière par git : un nouveau rendu prendrait les modèles de la copie de travail.
    expect(readme).toContain('git log --oneline -- .');
    expect(readme).toContain('git restore --source=<commit> --staged --worktree -- .');
    expect(readme).toContain('Ne pas refaire le rendu avec un outil plus récent');
    expect(readme).toContain('vaut pour `0008_previews.sql` seule');
    // Contrôles qui prouvent : OPTIONS n'est répondu 204 que par core, le 404 nu ne dit rien.
    expect(readme).toContain('-X OPTIONS https://newgate-content.example.org/d');
    expect(readme).toContain("grep -o 'sandbox allow-scripts[^;]*'");
    expect(readme).not.toContain('`/m/`');
    expect(readme).not.toMatch(/\{\{|\}\}/);
    const mailReadme = withViewer['with mail'].out['README.md'];
    expect(mailReadme).toContain('`/m/`');
    expect(mailReadme).toContain('## Aperçus');
    expect(mailReadme).not.toMatch(/\{\{|\}\}/);
    expect(files['README.md']).not.toMatch(/Aperçus|\/v\//);
  });

  it('rolls back from the last render that was deployed, after a failed deployment too', () => {
    const section = (markdown: string | undefined, title: string) =>
      new RegExp(`### ${title}\\n([\\s\\S]*?)(?=\\n#{2,3} )`).exec(markdown ?? '')?.[1] ?? '';
    const rollback = (text: string) =>
      [...text.matchAll(/```sh\n([\s\S]*?)```/g)]
        .flatMap((block) => (block[1] ?? '').split('\n'))
        .map((line) => line.replace(/\s+#.*$/, '').trim())
        .filter((line) => line !== '' && !line.startsWith('#'));
    const general = section(preview.out['README.md'], 'Retour arrière');
    const commands = rollback(general);
    // deploy.sh ne demande le commit qu'après un succès : un rendu raté se commite d'abord, seul.
    expect(commands).toEqual([
      'git status --short -- .',
      'git add -A -- . && git commit -m "newgate : rendu raté" -- .',
      'sudo systemctl disable --now newgate-account-sync.timer',
      'sudo systemctl disable --now newgate-scan-shared.timer',
      'head -1 compose.yaml',
      'git log --oneline -- .',
      'git show <commit>:./compose.yaml | head -1',
      'git restore --source=<commit> --staged --worktree -- .',
      'git commit -m "newgate : retour au rendu précédent" -- .',
      'sudo ./deploy.sh',
    ]);
    // La première ligne du rendu nomme son commit NewGate, ce que la commande ci-dessus lit.
    expect(preview.out['compose.yaml'].split('\n')[0]).toContain(`pour le commit ${COMMIT}`);
    const documented = readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'docs', 'ops', 'instance.md'),
      'utf8',
    );
    expect(rollback(section(documented, 'Retour arrière des aperçus'))).toEqual(commands);
    // Une seule procédure dans le README : la même sans visionneuse, et la section des aperçus y renvoie.
    expect(section(files['README.md'], 'Retour arrière')).toBe(general);
    expect(rollback(section(preview.out['README.md'], 'Retour arrière des aperçus'))).toEqual([]);
    expect(general).not.toContain('Refaire le rendu pour ce commit');
    expect(general).toContain('restauration de la sauvegarde');
    for (const text of [general, section(documented, 'Retour arrière des aperçus')]) {
      // La ligne à reprendre se reconnaît à son commit NewGate, pas à son rang.
      expect(text).toContain('dont le commit NewGate diffère de celui qu’on quitte');
      expect(text).toContain('jamais une ligne « rendu raté »');
    }
    // Avant chaque deploy.sh, avec l'éditeur : documents fermés.
    for (const text of [
      section(withViewer['with the office editor'].out['README.md'], 'Retour arrière'),
      section(preview.out['README.md'], 'Retour arrière des aperçus'),
      section(documented, 'Retour arrière des aperçus'),
      section(documented, 'Mettre en service').concat(documented.split('## 10. ')[1] ?? ''),
    ]) {
      expect(text).toContain('attendre une minute');
    }
  });

  it('warns that going back before the viewer drops the antivirus hardening', () => {
    const documented = readFileSync(
      join(import.meta.dirname, '..', '..', '..', 'docs', 'ops', 'instance.md'),
      'utf8',
    );
    for (const text of [documented.split('## 10. ')[1] ?? '', preview.out['README.md']]) {
      expect(text).toContain('`ScanImageFuzzyHash no`');
      expect(text).toContain('arrêter l’antivirus');
    }
  });

  it('asks for the Traefik that knows observability per router (3.3)', () => {
    expect(files['README.md']).toContain('Traefik 3.3 ou plus récent');
  });

  // Référence : le rendu d'avant la visionneuse (831d1d0). Une instance sans hôte de contenu ne doit
  // pas changer d'un octet ; ne mettre ces fichiers à jour que pour un changement voulu de sa stack.
  it.each([
    ['plain', exampleInstance()],
    ['office', withOffice()],
  ])('renders an instance without hosts.content byte for byte (%s)', async (name, raw) => {
    const out = renderStack(
      parseInstance(raw),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-23',
      loadTemplates(),
    );
    for (const file of ['compose.yaml', 'README.md'] as const) {
      await expect(out[file]).toMatchFileSnapshot(
        `./__snapshots__/no-content-${name}.${file}.snap`,
      );
    }
  });

  it('leaves an instance without hosts.content without any trace of the viewer', () => {
    for (const rendered of [files, render(withOffice()).out]) {
      expect(Object.values(rendered).join('\n')).not.toMatch(
        /newgate-content|newgate-viewer|NEWGATE_CONTENT|\b8082\b/,
      );
    }
    expect(compose.services.web?.environment).not.toHaveProperty('NEWGATE_APP_ORIGIN');
  });
});

describe('office editor (D-84, D-85)', () => {
  const render = (raw: Record<string, unknown>) => {
    const out = renderStack(
      parseInstance(raw),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      loadTemplates(),
    );
    return { out, compose: parse(out['compose.yaml']) as typeof compose };
  };
  const office = render(withOffice());
  const of = (name: string) => office.compose.services[name];
  const collabora = of('collabora') as unknown as Record<string, unknown>;

  it('keeps every router without access logs out of the traces too (tokens in the address)', () => {
    const labels = Object.values(office.compose.services).flatMap((service) =>
      Object.entries(service.labels ?? {}),
    );
    const quiet = labels
      .filter(([key, value]) => key.endsWith('.observability.accessLogs') && value === 'false')
      .map(([key]) => key.replace(/\.accessLogs$/, '.tracing'));
    for (const router of [
      'newgate-office',
      'newgate-office-ws',
      'newgate-office-uploads',
      'newgate-api',
    ]) {
      expect(quiet).toContain(`traefik.http.routers.${router}.observability.tracing`);
    }
    for (const key of quiet) expect(Object.fromEntries(labels)[key], key).toBe('false');
  });

  it('asks for a Traefik that logs at INFO or above', () => {
    expect(office.out['README.md']).toMatch(/Traefik.*niveau `INFO`/);
  });

  it('leaves an instance without hosts.office unchanged', () => {
    for (const [name, content] of Object.entries(files)) {
      if (name === 'deploy.sh') continue;
      expect(content, name).not.toMatch(/office|collabora\b|landlock/i);
    }
    // Et avec lui, les autres services ne changent que là où c'est prévu.
    for (const [name, service] of services) {
      if (name === 'core' || name === 'web') continue;
      expect(of(name), name).toEqual(service);
    }
  });

  it('keeps the editor on its own internal network, shared with core and web only', () => {
    expect(office.compose.networks.office).toEqual({ internal: true });
    const members = Object.entries(office.compose.services)
      .filter(([, s]) => Object.values(s.networks ?? []).includes('office'))
      .map(([name]) => name);
    expect(members.sort()).toEqual(['collabora', 'core', 'web']);
    expect(collabora.networks).toEqual(['office']);
    expect(of('core')?.networks).toEqual(['db', 'storage', 'proxy', 'groupware', 'office']);
    expect(of('web')?.networks).toEqual(['proxy', 'office']);
  });

  it('runs the editor without any privilege, under memory, processor and process limits', () => {
    expect(collabora).toEqual({
      image: COLLABORA_IMAGE,
      container_name: 'newgate-collabora',
      restart: 'unless-stopped',
      mem_limit: '1536m',
      // Égal à mem_limit : pas d'échange sur disque en plus.
      memswap_limit: '1536m',
      cpus: 2,
      pids_limit: 512,
      security_opt: ['no-new-privileges:true'],
      cap_drop: ['ALL'],
      read_only: true,
      tmpfs: [
        '/tmp:uid=1001,gid=1001',
        '/opt/cool/child-roots:exec,uid=1001,gid=1001',
        '/opt/cool/cache:uid=1001,gid=1001',
      ],
      logging: { driver: 'json-file', options: { 'max-size': '10m', 'max-file': '3' } },
      command: collaboraParams({
        appOrigin: 'https://newgate.example.org',
        publicHost: 'newgate-office.example.org',
        wopiUrl: 'http://newgate-core:3000',
        listen: 'any',
      }),
      volumes: [
        {
          type: 'bind',
          source: `${instance.paths.secretsDir}/newgate-office-proof.pem`,
          target: '/etc/coolwsd/proof_key',
          read_only: true,
          bind: { create_host_path: false },
        },
      ],
      networks: ['office'],
      healthcheck: {
        test: ['CMD', '/usr/bin/coolwsd', '--probe', '--o:ssl.enable=false'],
        interval: '10s',
        timeout: '10s',
        retries: 6,
        start_period: '60s',
      },
    });
    expect(office.out['compose.yaml']).toMatch(/image: collabora\/code@sha256:\w+ {2}# figé le/);
    const memory = { collabora: '2g' };
    expect(render(withOffice({ ...exampleInstance(), memory })).compose.services.collabora).toEqual(
      { ...collabora, mem_limit: '2g', memswap_limit: '2g' },
    );
  });

  it('plugs core and web into the editor, without waiting for it', () => {
    expect(of('core')?.environment).toMatchObject({
      NEWGATE_APP_URL: 'https://newgate.example.org',
      NEWGATE_OFFICE_PUBLIC_URL: 'https://newgate-office.example.org',
      NEWGATE_OFFICE_INTERNAL_URL: 'http://newgate-collabora:9980',
      NEWGATE_OFFICE_WOPI_URL: 'http://newgate-core:3000',
    });
    expect(of('web')?.environment).toMatchObject({
      NEWGATE_APP_ORIGIN: 'https://newgate.example.org',
      NEWGATE_OFFICE_ORIGIN: 'https://newgate-office.example.org',
      NEWGATE_OFFICE_UPSTREAM: 'newgate-collabora:9980',
      NEWGATE_OFFICE_RELAY_UPSTREAM: 'newgate-core:3000',
    });
    for (const [name, s] of Object.entries(office.compose.services)) {
      expect(Object.keys(s.depends_on ?? {}), name).not.toContain('collabora');
    }
  });

  it('routes the editor host to web only, limited by address and without access logs', () => {
    expect(of('web')?.labels).toMatchObject({
      'traefik.http.routers.newgate-web.rule': 'Host(`newgate.example.org`)',
      'traefik.http.routers.newgate-office.rule': 'Host(`newgate-office.example.org`)',
      'traefik.http.routers.newgate-office.middlewares':
        'newgate-office-hsts@docker,newgate-office-rate@docker',
      'traefik.http.middlewares.newgate-office-rate.ratelimit.average': '20',
      'traefik.http.middlewares.newgate-office-rate.ratelimit.burst': '300',
      'traefik.http.routers.newgate-office-ws.rule':
        'Host(`newgate-office.example.org`) && Path(`/cool/ws`)',
      'traefik.http.routers.newgate-office-ws.middlewares':
        'newgate-office-ws-hsts@docker,newgate-office-ws-rate@docker,newgate-office-ws-inflight@docker',
      'traefik.http.middlewares.newgate-office-ws-rate.ratelimit.average': '1',
      'traefik.http.middlewares.newgate-office-ws-rate.ratelimit.burst': '10',
      'traefik.http.middlewares.newgate-office-ws-inflight.inflightreq.amount': '10',
      // Sans ce critère, Traefik compterait par hôte demandé : une limite commune à tous.
      'traefik.http.middlewares.newgate-office-ws-inflight.inflightreq.sourcecriterion.ipstrategy.depth':
        '0',
    });
    const labels = of('web')?.labels ?? {};
    for (const router of ['newgate-office', 'newgate-office-ws', 'newgate-office-uploads']) {
      expect(labels).toMatchObject({
        [`traefik.http.routers.${router}.entrypoints`]: 'private',
        [`traefik.http.routers.${router}.tls`]: 'true',
        [`traefik.http.routers.${router}.tls.options`]: 'tls13@file',
        // Le jeton d'édition est dans l'adresse de la WebSocket.
        [`traefik.http.routers.${router}.observability.accessLogs`]: 'false',
        [`traefik.http.middlewares.${router}-hsts.headers.stsSeconds`]: '15552000',
        [`traefik.http.services.${router}.loadbalancer.server.port`]: '8081',
      });
    }
    const rule = labels['traefik.http.routers.newgate-office.rule'] ?? '';
    expect(Number(labels['traefik.http.routers.newgate-office-ws.priority'])).toBeGreaterThan(
      rule.length,
    );
    // WOPI n'est jamais publié, et Collabora n'a aucune étiquette.
    expect(collabora.labels).toBeUndefined();
    expect(JSON.stringify(of('core')?.labels)).not.toMatch(/office|wopi/);
  });

  it('lets one address send only a few bodies at once: the editor keeps them in memory', () => {
    const labels = of('web')?.labels ?? {};
    const name = 'newgate-office-uploads';
    expect(labels).toMatchObject({
      // Image insérée et collage : seuls envois sous /cool/ que la liste blanche admet.
      [`traefik.http.routers.${name}.rule`]:
        'Host(`newgate-office.example.org`) && Method(`POST`) && PathPrefix(`/cool/`)',
      [`traefik.http.routers.${name}.middlewares`]: `${name}-hsts@docker,newgate-office-rate@docker,${name}-inflight@docker`,
      [`traefik.http.middlewares.${name}-inflight.inflightreq.amount`]: '4',
      [`traefik.http.middlewares.${name}-inflight.inflightreq.sourcecriterion.ipstrategy.depth`]:
        '0',
    });
    const rule = labels['traefik.http.routers.newgate-office.rule'] ?? '';
    expect(Number(labels[`traefik.http.routers.${name}.priority`])).toBeGreaterThan(rule.length);
  });

  it('documents the editor in the README: host, secrets, monitor, memory', () => {
    const readme = office.out['README.md'];
    expect(readme).toContain('| `https://newgate-office.example.org` |');
    expect(readme).toContain('`https://newgate-office.example.org/health`');
    expect(readme).toContain('`newgate-office-proof.pem`');
    expect(readme).toContain('OOMKilled');
    expect(readme).toContain('RestartCount');
    expect(readme).toContain('admin office revoke');
    // Sonde de l'hôte depuis l'espace réseau de Collabora (ufw ne couvre pas les ports publiés).
    expect(readme).toContain('--network container:newgate-collabora');
    // Toutes les adresses où Traefik publie, et les ports du mail ; une passerelle vide arrête tout.
    expect(readme).toContain('for host in $HOSTS; do for port in 22 443 465 587 993; do');
    expect(readme).toContain('[ -n "$GW" ] ||');
    expect(readme).not.toContain('deny (incoming)');
    // Aucun champ du modèle non remplacé ; {{.Champ}} et {{range …}} sont pour docker inspect.
    expect(readme).not.toMatch(/\{\{\w+\}\}/);
  });

  it('goes along with the mail', () => {
    const mail = exampleMailInstance({ domains: { primary: 'example.org' } });
    const both = render(withOffice(mail)).compose.services;
    expect(both.core?.environment).toMatchObject({
      NEWGATE_APP_URL: 'https://newgate.example.org',
      NEWGATE_CONTENT_URL: 'https://newgate-content.example.org',
      NEWGATE_OFFICE_PUBLIC_URL: 'https://newgate-office.example.org',
    });
    expect(both.stalwart).toEqual(render(mail).compose.services.stalwart);
  });
});

// Compose ne recrée pas un conteneur quand seul le contenu d'un fichier monté change.
describe('mounted configuration files', () => {
  const LABEL = 'newgate.config-sha256';
  /** Keycloak ne lit le royaume qu'à sa première importation : le recréer ne l'appliquerait pas. */
  const NOT_REREAD = ['realm-newgate.json'];
  const raw = withOffice(withContent(exampleMailInstance({ domains: { primary: 'example.org' } })));
  const render = (templates = loadTemplates()) => {
    const out = renderStack(
      parseInstance(raw),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      templates,
    ) as Record<string, string>;
    return { out, services: (parse(out['compose.yaml'] ?? '') as typeof compose).services };
  };
  const mountedBy = (service: Service) =>
    (service.volumes ?? [])
      .filter((volume) => typeof volume === 'string' && volume.startsWith('./'))
      .map((volume) => volume.slice(2).split(':')[0] ?? '')
      .filter((name) => !NOT_REREAD.includes(name));
  const { out, services: rendered } = render();

  it('labels every service that mounts a rendered file with their fingerprint', () => {
    const mounting = Object.entries(rendered).filter(([, s]) => mountedBy(s).length > 0);
    expect(mounting.map(([name]) => name).sort()).toEqual(
      expect.arrayContaining(['clamd', 'freshclam', 'postgres', 'stalwart', 'unbound']),
    );
    for (const [name, service] of mounting) {
      const hash = createHash('sha256');
      for (const file of mountedBy(service)) hash.update(`${file}\0${out[file] ?? ''}\0`);
      expect(service.labels?.[LABEL], name).toBe(hash.digest('hex'));
    }
    for (const [name, service] of Object.entries(rendered)) {
      if (mountedBy(service).length === 0) expect(service.labels?.[LABEL], name).toBeUndefined();
    }
    // Les routes de Traefik restent sur le service qui en a aussi.
    expect(rendered.stalwart?.labels?.['traefik.enable']).toBe('true');
  });

  it.each([
    ['clamdConf', ['clamd']],
    ['canary', ['clamd']],
    ['freshclamConf', ['freshclam']],
    ['unbound', ['unbound']],
    ['walArchive', ['postgres']],
  ] as const)('a change of %s changes only the services %j', (template, expected) => {
    const templates = loadTemplates();
    const changed = render({ ...templates, [template]: `${templates[template]}# changé\n` });
    const names = Object.keys(rendered).filter(
      (name) => changed.services[name]?.labels?.[LABEL] !== rendered[name]?.labels?.[LABEL],
    );
    expect(names).toEqual(expected);
  });
});

describe('webmail announced to the interface', () => {
  const webEnvironment = (raw: Record<string, unknown>) => {
    const out = renderStack(
      parseInstance(raw),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      loadTemplates(),
    );
    return (parse(out['compose.yaml']) as typeof compose).services.web?.environment;
  };
  const mail = exampleMailInstance({ domains: { primary: 'example.org' } });

  it('says so with a mail section, with or without the viewer host', () => {
    expect(webEnvironment(mail)?.NEWGATE_WEBMAIL).toBe('true');
    expect(webEnvironment(withContent(mail))?.NEWGATE_WEBMAIL).toBe('true');
  });

  it('says nothing without mail, even with a content host', () => {
    expect(webEnvironment(withContent())).toHaveProperty('NEWGATE_CONTENT_ORIGIN');
    expect(webEnvironment(withContent())).not.toHaveProperty('NEWGATE_WEBMAIL');
    expect(webEnvironment(exampleInstance())).not.toHaveProperty('NEWGATE_WEBMAIL');
  });
});

describe('other rendered files', () => {
  it('takes the organization id from its creation in the README, never from a search', () => {
    // La recherche de Keycloak porte sur le nom : un alias absent du nom ne donnerait aucun id, un
    // alias contenu dans un autre nom en donnerait plusieurs.
    expect(files['README.md']).toMatch(/ORG=\$\(\$KC create organizations [^\n]*-i /);
    expect(files['README.md']).not.toMatch(/get organizations[^\n]*search/);
  });

  it('documents the DAV host: DNS record, secrets of Stalwart and its monitor (D-63, D-66)', () => {
    const readme = files['README.md'];
    expect(readme).toContain('| `https://newgate-dav.example.org` |');
    expect(readme).toContain('`newgate-stalwart.env`');
    expect(readme).toContain('`newgate-stalwart-jwks.json`');
    expect(readme).toContain('`https://newgate-dav.example.org/dav/cal`');
  });

  it('ships deploy.sh, secrets.sh, the realm and a README naming the commit', () => {
    expect(Object.keys(files).sort()).toEqual(
      [
        'README.md',
        'account.sh',
        'canary.sh',
        'clamd.conf',
        'compose.yaml',
        'deploy.sh',
        'freshclam.conf',
        'mail-addresses.json',
        'realm-newgate.json',
        'scan-firewall.nft',
        'scan-host.sh',
        'secrets.sh',
        'stalwart-config.json',
        'stalwart-plan.ndjson',
      ].sort(),
    );
    expect(files['README.md']).toContain(COMMIT);
    expect(files['README.md']).toContain('newgate.example.org');
    expect(files['README.md']).not.toMatch(/\{\{|\}\}/);
    expect(files['realm-newgate.json']).toContain('https://newgate.example.org/*');
    expect(files['realm-newgate.json']).not.toContain('__NEWGATE_');
  });
});

describe('mail client configuration (D-74, D-82)', () => {
  const render = (mail: Record<string, unknown>) => {
    const out = renderStack(
      parseInstance(exampleMailInstance(mail)),
      { commit: COMMIT, digests: DIGESTS },
      '2026-12-08',
      loadTemplates(),
    );
    const { services } = parse(out['compose.yaml']) as typeof compose;
    return { readme: out['README.md'], labels: services.stalwart?.labels ?? {} };
  };
  const domains = { primary: 'example.org', secondary: ['ancien.example'] };

  it('routes only the two configuration paths, on the autoconfig host of every mail domain', () => {
    expect(render({ domains }).labels).toMatchObject({
      'traefik.http.routers.newgate-autoconfig.rule':
        '(Host(`autoconfig.example.org`) || Host(`autoconfig.ancien.example`)) && (Path(`/mail/config-v1.1.xml`) || Path(`/.well-known/autoconfig/mail/config-v1.1.xml`))',
      'traefik.http.routers.newgate-autoconfig.entrypoints': 'private',
      'traefik.http.routers.newgate-autoconfig.tls': 'true',
      'traefik.http.routers.newgate-autoconfig.tls.options': 'tls13@file',
      'traefik.http.routers.newgate-autoconfig.middlewares': 'newgate-autoconfig-hsts@docker',
      'traefik.http.services.newgate-autoconfig.loadbalancer.server.port': '8080',
    });
  });

  it('keeps the address, sent in the URL by the client, out of the access logs', () => {
    expect(render({ domains }).labels).toMatchObject({
      'traefik.http.routers.newgate-autoconfig.observability.accessLogs': 'false',
    });
  });

  it('names the hosts the certificate must cover in the README', () => {
    expect(render({ domains }).readme).toContain(
      '`autoconfig.example.org`, `autoconfig.ancien.example`',
    );
  });

  it('leaves an instance without mail unchanged', () => {
    expect(Object.values(files).join('\n')).not.toContain('autoconfig');
  });
});
