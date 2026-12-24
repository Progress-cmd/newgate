// Stalwart dans la pile de dev (tâche 4 du plan 2.1, D-63, D-66, D-69).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exportJWK, generateKeyPair } from 'jose';
import { describe, expect, it } from 'vitest';
import { PUBLISHED_STALWART_IMAGE } from '@newgate/testing';
import { parse } from 'yaml';
import { devAppEnv, ROOT } from './dev-env.ts';
import {
  AUTOCONFIG_PATHS,
  DAV_PATHS,
  DEV_MAIL,
  DEV_STALWART,
  SIGNING_KEY_FILE,
  davProbes,
  devStalwartPlan,
  issuerDocuments,
  NEVER_GRANTED,
} from './stalwart.ts';

type Operation = { '@type': string; object: string; value: Record<string, unknown> };

const plan = devStalwartPlan();
const operations = plan
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as Operation);
const bodies = (object: string): Record<string, unknown>[] =>
  operations
    .filter((op) => op.object === object)
    .flatMap((op) =>
      op['@type'] === 'update'
        ? [op.value]
        : (Object.values(op.value) as Record<string, unknown>[]),
    );

describe('devStalwartPlan', () => {
  it('trusts only the static dev issuer (D-69)', () => {
    expect(DEV_STALWART.issuerUrl).toBe('http://127.0.0.1:18091');
    expect(bodies('Directory')).toEqual([
      expect.objectContaining({ '@type': 'Oidc', issuerUrl: DEV_STALWART.issuerUrl }),
    ]);
  });

  it('turns off directory queries, free/busy sharing and scheduling', () => {
    expect(bodies('Sharing')).toContainEqual(
      expect.objectContaining({ allowDirectoryQueries: false }),
    );
    expect(bodies('Calendar')).toContainEqual(expect.objectContaining({ shareFreeBusy: false }));
    expect(bodies('CalendarScheduling')).toContainEqual(expect.objectContaining({ enable: false }));
  });

  it('gives users an allow-list role without any cross-account permission', () => {
    const [role] = bodies('Role');
    const granted = Object.keys(role?.enabledPermissions ?? {});
    expect(granted).toContain('authenticate');
    expect(granted).toContain('davCalPropFind');
    for (const permission of NEVER_GRANTED) expect(granted).not.toContain(permission);
    expect(
      granted.filter((p) =>
        /^(dav|jmap).*(Acl|Copy|Lock)$|^imapAcl|Principal|Scheduling|davFile/.test(p),
      ),
    ).toEqual([]);
  });

  it('listens on the loopback only: HTTP, then SMTP, submissions (465 and 587) and IMAP in TLS, never POP3 or Sieve', () => {
    expect(bodies('NetworkListener')).toEqual([
      expect.objectContaining({ protocol: 'http', bind: { '127.0.0.1:18090': true } }),
      expect.objectContaining({
        name: 'smtp',
        protocol: 'smtp',
        bind: { '127.0.0.1:2525': true },
        useTls: true,
        implicitTls: false,
      }),
      expect.objectContaining({
        name: 'submissions',
        protocol: 'smtp',
        bind: { '127.0.0.1:465': true },
        implicitTls: true,
      }),
      expect.objectContaining({
        name: 'submission',
        protocol: 'smtp',
        bind: { '127.0.0.1:587': true },
        useTls: true,
        implicitTls: false,
      }),
      expect.objectContaining({
        name: 'imaps',
        protocol: 'imap',
        bind: { '127.0.0.1:993': true },
        implicitTls: true,
      }),
    ]);
    expect(plan).not.toMatch(/"protocol":"(lmtp|pop3|manageSieve)"/i);
    expect(plan).not.toMatch(/0\.0\.0\.0|\[::\]/);
  });

  it('presents the certificate signed by the dev CA, so that a mail client that trusts it asks nothing', () => {
    expect(bodies('Certificate')).toEqual([
      {
        certificate: { '@type': 'File', filePath: '/etc/newgate-dev-tls/server.pem' },
        privateKey: { '@type': 'File', filePath: '/etc/newgate-dev-tls/server.key' },
      },
    ]);
  });

  it('relays every non-local message to Mailpit, never to the Internet', () => {
    expect(bodies('MtaRoute')).toEqual([
      expect.objectContaining({
        '@type': 'Relay',
        name: 'mailpit',
        host: '127.0.0.1',
        port: 1025,
        protocol: 'smtp',
      }),
    ]);
    expect(bodies('MtaOutboundStrategy')).toEqual([
      expect.objectContaining({
        route: {
          match: { 0: { if: 'is_local_domain(rcpt_domain)', then: "'local'" } },
          else: "'mailpit'",
        },
      }),
    ]);
  });

  it('reads the client address from the proxy header (D-63)', () => {
    expect(bodies('Http')).toContainEqual(
      expect.objectContaining({ clientIpSource: 'xForwardedFor', forwardedHops: 1 }),
    );
  });

  it('never downloads ASN or geolocation data at run time', () => {
    expect(bodies('Asn')).toEqual([{ '@type': 'Disabled' }]);
  });

  it('logs at info level at most, never debug or trace', () => {
    const [tracer] = bodies('Tracer');
    expect(['info', 'warn', 'error']).toContain(tracer?.level);
  });
});

describe('devAppEnv', () => {
  it('points core at the Stalwart, issuer, key and domain of the dev stack', () => {
    const env = devAppEnv();
    expect(env.NEWGATE_MODULES?.split(',')).toEqual(
      expect.arrayContaining(['mail', 'calendar', 'contacts', 'email']),
    );
    expect(env.NEWGATE_DATABASE_URL_CALENDAR).toBeUndefined();
    expect(env.NEWGATE_DATABASE_URL_CONTACTS).toBeUndefined();
    expect(env.NEWGATE_DATABASE_URL_EMAIL).toMatch(/^postgres:\/\/ng_email:/);
    expect(env).toMatchObject({
      NEWGATE_STALWART_JMAP_URL: `http://${DEV_STALWART.httpBind}`,
      NEWGATE_STALWART_ISSUER: DEV_STALWART.issuerUrl,
      NEWGATE_STALWART_TOKEN_KEY_FILE: SIGNING_KEY_FILE,
      NEWGATE_STALWART_ACCOUNT_DOMAIN: DEV_STALWART.technicalDomain,
    });
    expect(env.NEWGATE_DAV_URL).toMatch(/^https:\/\/dav\.newgate\.localhost(:\d+)?$/);
  });
});

describe('issuerDocuments', () => {
  it('publishes the discovery document and the public key only', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: 'dev-1' };
    const docs = issuerDocuments(DEV_STALWART.issuerUrl, jwk);
    expect(docs.discovery).toMatchObject({
      issuer: DEV_STALWART.issuerUrl,
      jwks_uri: `${DEV_STALWART.issuerUrl}/jwks.json`,
    });
    expect(docs.jwks.keys).toEqual([
      { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, kid: 'dev-1', alg: 'ES256', use: 'sig' },
    ]);
    expect(JSON.stringify(docs)).not.toContain(String(jwk.d));
  });
});

const caddyfile = readFileSync(join(ROOT, 'infra/services/caddy/Caddyfile'), 'utf8');
/** Corps d'un bloc de site du Caddyfile, à partir de son adresse. */
const site = (address: string): string => {
  const start = caddyfile.indexOf(`\n${address} {`);
  if (start < 0) return '';
  const end = caddyfile.indexOf('\n}', start);
  return caddyfile.slice(start, end);
};

describe('Caddyfile', () => {
  it('routes exactly the DAV allow-list on the dav host, and nothing else', () => {
    const dav = site('dav.newgate.localhost');
    const matcher = /@dav path (.+)/.exec(dav)?.[1]?.split(/\s+/) ?? [];
    expect(matcher.sort()).toEqual(DAV_PATHS.map((p) => (p.endsWith('/') ? `${p}*` : p)).sort());
    expect(dav).toMatch(/handle \{\s*respond 404\s*\}/);
  });

  it('routes messages, attachments and previews on the content host (D-77, D-94)', () => {
    const content = site('content.newgate.localhost');
    expect(/@content path (.+)/.exec(content)?.[1]).toBe('/m/* /a/* /d');
    expect(content).toMatch(/handle \{\s*respond 404\s*\}/);
  });

  it('accepts 50 MiB on the attachment upload and import batches only, 1 MiB on the rest of the API', () => {
    const app = site('newgate.localhost');
    expect(app).toMatch(
      /handle \/api\/v1\/email\/attachments \{\s*request_body \{\s*max_size 52428800/,
    );
    expect(app).toMatch(
      /@importBatch path_regexp \^\/api\/v1\/email\/imports\/\[0-9a-f-\]\+\/messages\$\s*handle @importBatch \{\s*request_body \{\s*max_size 52428800/,
    );
    expect(app).toMatch(/handle \/api\/\* \{\s*request_body \{\s*max_size 1048576/);
  });

  it('redirects the well-known DAV paths of the app host to the dav host', () => {
    const app = site('newgate.localhost');
    expect(app).toMatch(/redir \/\.well-known\/caldav https:\/\/dav\.newgate\.localhost/);
    expect(app).toMatch(/redir \/\.well-known\/carddav https:\/\/dav\.newgate\.localhost/);
  });

  it('serves the issuer documents over loopback HTTP only, never on an HTTPS host', () => {
    expect(site('http://127.0.0.1:18091')).toContain('file_server');
    for (const host of ['newgate.localhost', 'dav.newgate.localhost', 'auth.newgate.localhost']) {
      expect(site(host)).not.toMatch(/stalwart-issuer|jwks/);
    }
  });
});

describe('dev.yml', () => {
  const compose = parse(readFileSync(join(ROOT, 'infra/compose/dev.yml'), 'utf8')) as {
    services: Record<string, Record<string, unknown>>;
  };
  const stalwart = compose.services.stalwart ?? {};

  it('starts Stalwart only once its plan is applied (profile), on the host network', () => {
    expect(stalwart.profiles).toEqual(['stalwart']);
    expect(stalwart.network_mode).toBe('host');
  });

  it('runs the published image, pinned by digest, unless NEWGATE_STALWART_IMAGE says otherwise', () => {
    expect(PUBLISHED_STALWART_IMAGE).toMatch(
      /^ghcr\.io\/progress-cmd\/newgate-stalwart:sha-[0-9a-f]{40}@sha256:[0-9a-f]{64}$/,
    );
    expect(stalwart.image).toBe(`\${NEWGATE_STALWART_IMAGE:-${PUBLISHED_STALWART_IMAGE}}`);
  });

  it('binds the privileged ports as root with that single capability', () => {
    expect(stalwart).toMatchObject({
      user: '0:0',
      cap_drop: ['ALL'],
      cap_add: ['NET_BIND_SERVICE'],
      security_opt: ['no-new-privileges:true'],
    });
  });

  it('never runs Stalwart with a recovery administrator', () => {
    expect(JSON.stringify(stalwart.environment ?? {})).not.toMatch(/RECOVERY/);
  });

  it('checks health on the dev port, not the image default 8080', () => {
    expect(JSON.stringify(stalwart.healthcheck)).toContain('127.0.0.1:18090/healthz/live');
  });
});

describe('davProbes', () => {
  it('expects the allow-list to reach Stalwart and everything else to stop at Caddy', () => {
    const probes = davProbes('https://dav.newgate.localhost', 'https://newgate.localhost');
    const expected = (path: string) =>
      probes.find((p) => p.url === `https://dav.newgate.localhost${path}`)?.expect;
    expect(expected('/jmap/')).toBe(404);
    expect(expected('/jmap/session')).toBe(404);
    expect(expected('/dav/file/')).toBe(404);
    expect(expected('/admin')).toBe(404);
    expect(expected('/dav/cal/%2e%2e/%2e%2e/jmap/session')).toBe(404);
    expect(expected('/dav/cal/')).toBe(401);
    // Stalwart renvoie /.well-known/caldav vers /dav/cal, sans barre finale : DAVx⁵ et tsdav la suivent.
    expect(expected('/dav/cal')).toBe(401);
    expect(expected('/dav/card')).toBe(401);
    expect(expected('/dav/calendar')).toBe(404);
    expect(
      probes.find((p) => p.url === 'https://newgate.localhost/.well-known/caldav')?.expect,
    ).toBe(301);
  });
});

describe('autoconfig host (D-74)', () => {
  it('forwards exactly AUTOCONFIG_PATHS to Stalwart, everything else answers 404', () => {
    const caddyfile = readFileSync(
      join(import.meta.dirname, '..', '..', 'infra', 'services', 'caddy', 'Caddyfile'),
      'utf8',
    );
    const site = /^autoconfig\.newgate\.localhost \{\n([\s\S]*?)^\}/m.exec(caddyfile)?.[1] ?? '';
    expect(/@autoconfig path (.+)/.exec(site)?.[1]?.split(' ')).toEqual([...AUTOCONFIG_PATHS]);
    expect(site).toMatch(/handle \{\s+respond 404\s+\}/);
  });

  it('advertises only the services NewGate opens: no POP3, JMAP nor WebDAV files', () => {
    expect(Object.keys(bodies('SystemSettings')[0]?.services as object)).toEqual([
      'caldav',
      'carddav',
      'imap',
      'smtp',
    ]);
  });

  it('declares every dev address on the dev mail domain', () => {
    for (const address of Object.values(DEV_MAIL.addresses).flat()) {
      expect(address.endsWith(`@${DEV_MAIL.domain}`)).toBe(true);
    }
    expect(bodies('Domain').map((d) => d.name)).toContain(DEV_MAIL.domain);
  });
});
