// Stalwart dans la stack de production (D-59, D-63, D-66, D-69, D-70) : image NewGate par empreinte,
// réseaux, routes DAV, émetteur statique des jetons dérivés, plan et configuration.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { DAV_PATHS } from '../../devstack/stalwart.ts';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance } from './fixtures.ts';
import { loadTemplates, renderStack, STACK_MODULES, stackModules } from './render.ts';
import { ISSUER_SCRIPT, MAIL_RELAY_SECRET_PATH, STALWART_PIN, stalwartPlan } from './stalwart.ts';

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
  '2026-12-09',
  loadTemplates(),
);

interface Service {
  image: string;
  read_only?: boolean;
  user?: string;
  mem_limit?: string;
  env_file?: string[];
  environment?: Record<string, string | null>;
  volumes?: string[];
  networks?: string[] | Record<string, { aliases?: string[] } | null>;
  labels?: Record<string, string>;
  profiles?: string[];
  depends_on?: Record<string, { condition: string }>;
  entrypoint?: string[];
  healthcheck?: { test: string[] };
}
const compose = parse(files['compose.yaml']) as {
  services: Record<string, Service>;
  networks: Record<string, { internal?: boolean; ipam?: { config: { subnet: string }[] } }>;
};
const networksOf = (s: Service): string[] =>
  Array.isArray(s.networks) ? s.networks : Object.keys(s.networks ?? {});
const service = (name: string): Service => {
  const found = compose.services[name];
  if (found === undefined) throw new Error(`service ${name} absent`);
  return found;
};

describe('Stalwart service', () => {
  it('runs the newgate-stalwart image, pinned by digest, never an upstream image', () => {
    const image = `ghcr.io/example/newgate-stalwart:sha-${STALWART_PIN.commit}@${DIGESTS.stalwart}`;
    expect(service('stalwart').image).toBe(image);
    expect(service('stalwart-plan').image).toBe(image);
    expect(files['compose.yaml']).not.toMatch(/stalwartlabs\//);
    expect(STALWART_PIN.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('is hardened, with its own memory limit and its own secrets file', () => {
    expect(service('stalwart').read_only).toBe(true);
    expect(service('stalwart').mem_limit).toBe(instance.memory.stalwart);
    expect(service('stalwart').env_file).toEqual([
      `${instance.paths.secretsDir}/newgate-stalwart.env`,
    ]);
    expect(service('stalwart-plan').env_file).toEqual(service('stalwart').env_file);
    expect(service('stalwart').volumes).toEqual([
      './stalwart-config.json:/etc/stalwart/config.json:ro',
    ]);
  });

  it('stays off the storage network; among the app, only core shares groupware', () => {
    expect(compose.networks.groupware).toMatchObject({ internal: true });
    // proxy : Traefik y joint le DAV (D-66, D-71).
    expect(networksOf(service('stalwart'))).toEqual(['db', 'groupware', 'proxy']);
    expect(service('stalwart-issuer').networks).toEqual(['groupware']);
    expect(service('stalwart-plan').networks).toEqual(['db']);
    const onGroupware = Object.entries(compose.services)
      .filter(([, s]) => networksOf(s).includes('groupware'))
      .map(([name]) => name)
      .sort();
    expect(onGroupware).toEqual(['core', 'stalwart', 'stalwart-issuer']);
  });

  it('is reached by core over groupware only, never over the proxy network (D-66)', () => {
    // Le nom du conteneur répond sur chaque réseau commun, proxy compris ; l'alias n'existe que sur
    // groupware, dont le sous-réseau est fixé pour que Stalwart le reconnaisse.
    expect(service('stalwart').networks).toEqual({
      db: null,
      groupware: { aliases: ['newgate-stalwart-groupware'] },
      proxy: null,
    });
    expect(service('core').environment?.NEWGATE_STALWART_JMAP_URL).toBe(
      'http://newgate-stalwart-groupware:8080',
    );
    expect(compose.networks.groupware).toEqual({
      internal: true,
      ipam: { config: [{ subnet: instance.groupwareSubnet }] },
    });
  });

  it('waits for its issuer at every start, even when Docker restarts it without depends_on (D-69)', () => {
    // Au redémarrage de l'hôte, Docker relance les conteneurs sans suivre depends_on ; Stalwart
    // démarré avant l'émetteur garderait un annuaire cassé (fait 10).
    const [shell, flag, script = ''] = service('stalwart').entrypoint ?? [];
    expect([shell, flag]).toEqual(['/bin/sh', '-c']);
    expect(script).toContain(
      'until curl -fsS -o /dev/null http://newgate-stalwart-issuer:8080/jwks.json; do sleep 1; done',
    );
    expect(script).toMatch(
      /exec \/usr\/local\/bin\/stalwart --config \/etc\/stalwart\/config\.json$/,
    );
  });

  it('starts after Postgres and its issuer, which it reads only at startup (D-69)', () => {
    expect(service('stalwart').depends_on).toEqual({
      postgres: { condition: 'service_healthy' },
      'stalwart-issuer': { condition: 'service_healthy' },
    });
    expect(service('stalwart').healthcheck?.test.join(' ')).toContain(
      'http://127.0.0.1:8080/healthz/live',
    );
  });

  it('applies its plan from a one-off container in recovery mode, admin taken from the shell', () => {
    const plan = service('stalwart-plan');
    expect(plan.profiles).toEqual(['setup']);
    expect(plan.environment).toMatchObject({
      STALWART_RECOVERY_MODE: '1',
      STALWART_RECOVERY_MODE_BIND: '127.0.0.1',
      STALWART_RECOVERY_MODE_PORT: '8081',
    });
    // Valeur absente du rendu : docker compose la prend dans l'environnement de deploy.sh.
    expect(plan.environment?.STALWART_RECOVERY_ADMIN).toBeNull();
    expect(plan.volumes).toEqual([
      './stalwart-config.json:/etc/stalwart/config.json:ro',
      './stalwart-plan.ndjson:/etc/stalwart/plan.ndjson:ro',
    ]);
  });

  it('gives core the Stalwart addresses, the dav host and the groupware modules', () => {
    const core = service('core');
    expect(core.networks).toEqual(['db', 'storage', 'proxy', 'groupware']);
    expect(core.environment).toMatchObject({
      NEWGATE_MODULES: 'tenancy,identity,authz,drive,mail,calendar,contacts',
      NEWGATE_STALWART_JMAP_URL: 'http://newgate-stalwart-groupware:8080',
      NEWGATE_STALWART_ISSUER: 'http://newgate-stalwart-issuer:8080',
      NEWGATE_STALWART_ACCOUNT_DOMAIN: 'newgate-dav.example.org',
      NEWGATE_DAV_URL: 'https://newgate-dav.example.org',
    });
    expect(service('worker').environment?.NEWGATE_MODULES).toBe(core.environment?.NEWGATE_MODULES);
  });

  it('opens the webmail only on an instance that declares mail (D-76)', () => {
    expect(stackModules(instance)).not.toContain('email');
    const withMail = parseInstance(
      exampleMailInstance({
        domains: { primary: 'example.org', secondary: [] },
        addresses: { francis: ['francis@example.org'] },
        outbound: { mode: 'direct' },
      }),
    );
    expect(stackModules(withMail)).toEqual([...STACK_MODULES, 'email']);
  });
});

describe('Stalwart files', () => {
  it('renders the plan for the dav host, the internal issuer and one HTTP listener', () => {
    const lines = files['stalwart-plan.ndjson']
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as unknown);
    const text = JSON.stringify(lines);
    expect(text).toContain('"name":"newgate-dav.example.org"');
    expect(text).toContain('"issuerUrl":"http://newgate-stalwart-issuer:8080"');
    expect(text).toContain('"0.0.0.0:8080":true');
    expect(files['stalwart-plan.ndjson']).not.toContain('{{');
  });

  const planOps = (plan: string) =>
    plan
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map(
        (l) =>
          JSON.parse(l) as {
            '@type': string;
            object: string;
            value: Record<string, Record<string, unknown>>;
          },
      );
  const objects = (plan: string, object: string) =>
    planOps(plan)
      .filter((op) => op.object === object)
      .flatMap((op) => (op['@type'] === 'update' ? [op.value] : Object.values(op.value)));
  const withMail = (outbound: Record<string, unknown>) =>
    parseInstance(
      exampleMailInstance({
        domains: { primary: 'example.org', secondary: ['ancien.example.org'] },
        addresses: { francis: ['francis@example.org'] },
        outbound,
      }),
    );

  it('has no mail listener nor mail domain without a mail section', () => {
    expect(objects(stalwartPlan(instance), 'NetworkListener')).toHaveLength(1);
    expect(objects(stalwartPlan(instance), 'MtaRoute')).toEqual([]);
  });

  it('listens on 25, 465, 587 and 993 and signs the mail domains with DKIM when mail is declared', () => {
    const plan = stalwartPlan(withMail({ mode: 'direct' }));
    expect(objects(plan, 'NetworkListener').map((l) => Object.keys(l.bind as object)[0])).toEqual([
      '0.0.0.0:8080',
      '0.0.0.0:25',
      '0.0.0.0:465',
      '0.0.0.0:587',
      '0.0.0.0:993',
    ]);
    expect(
      objects(plan, 'Domain')
        .filter((d) => (d.dkimManagement as { '@type': string })['@type'] === 'Automatic')
        .map((d) => d.name),
    ).toEqual(['example.org', 'ancien.example.org']);
    expect(objects(plan, 'MtaOutboundStrategy')).toEqual([]);
  });

  it('sends through the relay in implicit TLS with a password file, never the direct MX, in relay mode', () => {
    const plan = stalwartPlan(
      withMail({ mode: 'relay', host: 'smtp.relais.example', port: 465, username: 'newgate' }),
    );
    expect(objects(plan, 'MtaRoute').filter((r) => r['@type'] === 'Relay')).toEqual([
      {
        '@type': 'Relay',
        name: 'relay',
        description: 'Relais sortant (instance.yaml, D-73)',
        host: 'smtp.relais.example',
        port: 465,
        protocol: 'smtp',
        implicitTls: true,
        allowInvalidCerts: false,
        auth: {
          '@type': 'Basic',
          username: 'newgate',
          secret: { '@type': 'File', filePath: MAIL_RELAY_SECRET_PATH },
        },
      },
    ]);
    expect(objects(plan, 'MtaOutboundStrategy')).toEqual([
      {
        route: {
          match: { 0: { if: 'is_local_domain(rcpt_domain)', then: "'local'" } },
          else: "'relay'",
        },
      },
    ]);
  });

  it('exempts the groupware network from rate limits and bans, and nothing else', () => {
    // Toutes les requêtes JMAP viennent de core : sans exemption, la limite par adresse (100 par
    // minute) serait partagée par tous les utilisateurs. Traefik ajoute la vraie adresse du client
    // DAV à X-Forwarded-For (forwardedHops: 1) : un client ne peut pas se faire passer pour core.
    const allowed = files['stalwart-plan.ndjson']
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as { object: string; value: Record<string, { address: string }> })
      .filter((l) => l.object === 'AllowedIp');
    expect(allowed.flatMap((l) => Object.values(l.value).map((v) => v.address))).toEqual([
      instance.groupwareSubnet,
    ]);
  });

  it('stores everything in the stalwart database of the internal Postgres, password from the env', () => {
    expect(JSON.parse(files['stalwart-config.json'])).toEqual({
      '@type': 'PostgreSql',
      host: 'newgate-postgres',
      port: 5432,
      database: 'stalwart',
      authUsername: 'stalwart',
      authSecret: { '@type': 'EnvironmentVariable', variableName: 'STALWART_DB_PASSWORD' },
    });
  });
});

describe('Traefik routers for DAV (D-63, D-70)', () => {
  const labels = (name: string) => service(name).labels ?? {};
  const allowList = DAV_PATHS.map((p) =>
    p.endsWith('/') ? `PathPrefix(\`${p}\`)` : `Path(\`${p}\`)`,
  );

  it('routes exactly the DAV allow-list of the dav host to Stalwart, with TLS 1.3 and HSTS', () => {
    expect(labels('stalwart')).toMatchObject({
      'traefik.enable': 'true',
      'traefik.http.routers.newgate-dav.rule': `Host(\`newgate-dav.example.org\`) && (${allowList.join(' || ')})`,
      'traefik.http.routers.newgate-dav.entrypoints': 'private',
      'traefik.http.routers.newgate-dav.tls.options': 'tls13@file',
      'traefik.http.services.newgate-dav.loadbalancer.server.port': '8080',
    });
    expect(labels('stalwart')['traefik.http.routers.newgate-dav.middlewares']).toBe(
      'newgate-dav-hsts@docker,newgate-dav-rate@docker,newgate-dav-inflight@docker,newgate-dav-limit@docker',
    );
  });

  it('keeps account names and event ids out of the access log (T21)', () => {
    expect(labels('stalwart')).toMatchObject({
      'traefik.http.routers.newgate-dav.observability.accessLogs': 'false',
      'traefik.http.routers.newgate-dav.observability.tracing': 'false',
    });
  });

  it('allows each address 600 requests a minute, and a first sync in one go (D-119)', () => {
    expect(labels('stalwart')).toMatchObject({
      'traefik.http.middlewares.newgate-dav-rate.ratelimit.average': '10',
      'traefik.http.middlewares.newgate-dav-rate.ratelimit.burst': '600',
      // IPv6 : un abonné a tout un /64, il compte pour une seule adresse.
      'traefik.http.middlewares.newgate-dav-rate.ratelimit.sourcecriterion.ipstrategy.ipv6subnet':
        '64',
      // Traefik oublie le seau après 2 s sans demande : des salves passeraient sans ce plafond.
      'traefik.http.middlewares.newgate-dav-inflight.inflightreq.amount': '32',
      'traefik.http.middlewares.newgate-dav-inflight.inflightreq.sourcecriterion.ipstrategy.depth':
        '0',
      'traefik.http.middlewares.newgate-dav-inflight.inflightreq.sourcecriterion.ipstrategy.ipv6subnet':
        '64',
    });
  });

  it('sends the well-known DAV paths of the app host to the dav host (301)', () => {
    expect(labels('stalwart')).toMatchObject({
      'traefik.http.routers.newgate-dav-discovery.rule':
        'Host(`newgate.example.org`) && (Path(`/.well-known/caldav`) || Path(`/.well-known/carddav`))',
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.regex':
        '^https://[^/]+/\\.well-known/(caldav|carddav)$',
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.replacement':
        'https://newgate-dav.example.org/.well-known/$1',
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.permanent': 'true',
    });
  });

  it('limits DAV and import bodies to 10 MiB at the proxy, never the drive uploads', () => {
    const MIB10 = String(10 * 1024 * 1024);
    expect(
      labels('stalwart')[
        'traefik.http.middlewares.newgate-dav-limit.buffering.maxRequestBodyBytes'
      ],
    ).toBe(MIB10);
    expect(labels('core')).toMatchObject({
      'traefik.http.routers.newgate-imports.rule':
        'Host(`newgate.example.org`) && (Path(`/api/v1/calendar/imports`) || Path(`/api/v1/contacts/imports`))',
      'traefik.http.middlewares.newgate-imports-limit.buffering.maxRequestBodyBytes': MIB10,
      'traefik.http.routers.newgate-imports.middlewares':
        'newgate-imports-hsts@docker,newgate-imports-limit@docker',
    });
    // Plus prioritaire que /api/ (règle plus longue, et priorité explicite).
    expect(Number(labels('core')['traefik.http.routers.newgate-imports.priority'])).toBeGreaterThan(
      labels('core')['traefik.http.routers.newgate-api.rule']?.length ?? 0,
    );
    expect(labels('core')['traefik.http.routers.newgate-api.middlewares']).toBe(
      'newgate-api-hsts@docker',
    );
  });
});

describe('static issuer of derived tokens (D-69)', () => {
  let port = 0;
  let child: ReturnType<typeof spawn> | undefined;
  const dir = mkdtempSync(join(tmpdir(), 'ng-issuer-'));
  const jwks = { keys: [{ kty: 'EC', crv: 'P-256', kid: 'k1', x: 'x', y: 'y', use: 'sig' }] };

  beforeAll(async () => {
    port = await new Promise<number>((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => {
        const address = probe.address();
        probe.close(() => {
          resolve(typeof address === 'object' && address !== null ? address.port : 0);
        });
      });
    });
    writeFileSync(join(dir, 'jwks.json'), JSON.stringify(jwks));
    child = spawn('node', ['-e', ISSUER_SCRIPT], {
      env: {
        ...process.env,
        ISSUER_URL: 'http://newgate-stalwart-issuer:8080',
        ISSUER_JWKS: join(dir, 'jwks.json'),
        PORT: String(port),
        HOST: '127.0.0.1',
      },
      stdio: 'ignore',
    });
    for (let i = 0; i < 50; i++) {
      try {
        await fetch(`http://127.0.0.1:${String(port)}/`);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });

  afterAll(() => {
    child?.kill();
  });

  const get = (path: string, method = 'GET') =>
    fetch(`http://127.0.0.1:${String(port)}${path}`, { method });

  it('serves the discovery document and the public keys, nothing else', async () => {
    const discovery = await get('/.well-known/openid-configuration');
    expect(discovery.status).toBe(200);
    expect(await discovery.json()).toMatchObject({
      issuer: 'http://newgate-stalwart-issuer:8080',
      jwks_uri: 'http://newgate-stalwart-issuer:8080/jwks.json',
    });
    const keys = await get('/jwks.json');
    expect(keys.status).toBe(200);
    expect(await keys.json()).toEqual(jwks);
    for (const path of ['/', '/jwks.json/../x', '/token', '/.well-known/']) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await get('/jwks.json', 'POST')).status).toBe(405);
  });
});
