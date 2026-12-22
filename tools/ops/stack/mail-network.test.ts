// Réseau du mail dans la stack (D-73, D-82) : entrées TCP de Traefik, adresse réelle par PROXY v2,
// certificat exporté, sortie réservée à Stalwart et à Unbound.
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { parseInstance } from '../instance.ts';
import { exampleInstance, exampleMailInstance } from './fixtures.ts';
import { loadTemplates, renderStack } from './render.ts';

const RELEASE = {
  commit: '0123456789abcdef0123456789abcdef01234567',
  digests: {
    core: `sha256:${'a'.repeat(64)}`,
    worker: `sha256:${'b'.repeat(64)}`,
    web: `sha256:${'c'.repeat(64)}`,
    stalwart: `sha256:${'d'.repeat(64)}`,
  },
};

interface Service {
  image: string;
  dns?: string[];
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  volumes?: string[];
  networks?: Record<string, Record<string, unknown> | null> | string[];
  labels?: Record<string, string>;
  depends_on?: Record<string, { condition: string }>;
  healthcheck?: { test: string[] };
}
interface Compose {
  services: Record<string, Service>;
  networks: Record<string, Record<string, unknown>>;
}
interface Operation {
  '@type': string;
  object: string;
  matchOn?: string[];
  value: Record<string, unknown>;
}

function render(outbound: Record<string, unknown> = { mode: 'direct' }, overrides: object = {}) {
  const files = renderStack(
    parseInstance({
      ...exampleMailInstance({ domains: { primary: 'example.org' }, outbound }),
      ...overrides,
    }),
    RELEASE,
    '2026-12-12',
    loadTemplates(),
  );
  const compose = parse(files['compose.yaml']) as Compose;
  const plan = files['stalwart-plan.ndjson']
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Operation);
  const service = (name: string) => {
    const found = compose.services[name];
    if (!found) throw new Error(`service ${name} absent`);
    return found;
  };
  /** Dernière valeur posée par le plan pour chaque propriété d'un singleton. */
  const singleton = (object: string): Record<string, unknown> =>
    Object.fromEntries<unknown>(
      plan
        .filter((op) => op.object === object && op['@type'] === 'update')
        .flatMap((op) => Object.entries(op.value)),
    );
  const values = (object: string) =>
    plan
      .filter((op) => op.object === object && op['@type'] !== 'update')
      .flatMap((op) => Object.values(op.value) as Record<string, unknown>[]);
  return { files, compose, plan, service, singleton, values };
}

const RELAY = { mode: 'relay', host: 'smtp.relais.example', port: 2465, username: 'newgate' };
const direct = render();
const withoutMail = renderStack(
  parseInstance(exampleInstance()),
  RELEASE,
  '2026-12-12',
  loadTemplates(),
);

describe('mail entry through Traefik (D-82)', () => {
  const tcp = (name: string) =>
    Object.fromEntries(
      Object.entries(direct.service('stalwart').labels ?? {})
        .filter(([key]) => key.startsWith(`traefik.tcp.`) && key.includes(`.${name}.`))
        .map(([key, value]) => [key.replace(`.${name}.`, '.'), value]),
    );

  it('routes each mail port from its own entrypoint, with the client address in PROXY v2', () => {
    for (const [name, entrypoint, port] of [
      ['newgate-smtp', 'smtp', '25'],
      ['newgate-submission', 'submission', '587'],
    ] as const) {
      // Le serveur parle le premier (bannière) : aucun TLS ne doit être attendu sur ces entrées.
      expect(tcp(name)).toEqual({
        'traefik.tcp.routers.rule': 'HostSNI(`*`)',
        'traefik.tcp.routers.entrypoints': entrypoint,
        'traefik.tcp.routers.service': name,
        'traefik.tcp.services.loadbalancer.server.port': port,
        'traefik.tcp.services.loadbalancer.proxyprotocol.version': '2',
      });
    }
    for (const [name, entrypoint, port] of [
      ['newgate-submissions', 'submissions', '465'],
      ['newgate-imaps', 'imaps', '993'],
    ] as const) {
      expect(tcp(name)).toEqual({
        'traefik.tcp.routers.rule': 'HostSNI(`*`)',
        'traefik.tcp.routers.entrypoints': entrypoint,
        'traefik.tcp.routers.service': name,
        'traefik.tcp.routers.tls.passthrough': 'true',
        'traefik.tcp.services.loadbalancer.server.port': port,
        'traefik.tcp.services.loadbalancer.proxyprotocol.version': '2',
      });
    }
  });

  it('never attaches an HTTP router to a mail entrypoint', () => {
    for (const { labels = {} } of Object.values(direct.compose.services)) {
      for (const [key, value] of Object.entries(labels)) {
        if (key.startsWith('traefik.http.routers.') && key.endsWith('.entrypoints')) {
          expect(value).toBe('private');
        }
      }
    }
  });

  it('trusts the PROXY header of Traefik only, on the mail listeners only', () => {
    const listeners = direct.values('NetworkListener');
    const trusted = Object.fromEntries(
      listeners.map((l) => [String(l.name), l.overrideProxyTrustedNetworks]),
    );
    const traefik = { '10.213.78.2/32': true };
    expect(trusted).toEqual({
      http: undefined,
      smtp: traefik,
      submissions: traefik,
      submission: traefik,
      imaps: traefik,
    });
  });

  it('announces the public name in MX and EHLO, and the private one to the clients', () => {
    const dav = 'newgate-dav.example.org';
    expect(direct.singleton('SystemSettings')).toMatchObject({
      defaultHostname: 'newgate-mail.example.org',
      mailExchangers: { 0: { hostname: 'newgate-mail.example.org', priority: 10 } },
      services: {
        caldav: { hostname: dav },
        carddav: { hostname: dav },
        imap: { hostname: dav },
        smtp: { hostname: dav },
      },
    });
  });
});

describe('certificate of Stalwart (D-82)', () => {
  const MOUNT = '/srv/secrets/newgate-stalwart-tls:/etc/newgate-tls:ro';

  it('reads the exported certificate from a folder that only Stalwart mounts', () => {
    expect(direct.service('stalwart').volumes).toContain(MOUNT);
    expect(direct.service('stalwart-plan').volumes).toContain(MOUNT);
    const others = Object.entries(direct.compose.services).filter(
      ([name]) => !['stalwart', 'stalwart-plan'].includes(name),
    );
    expect(JSON.stringify(others)).not.toContain('newgate-stalwart-tls');
  });

  it('serves it by default, and keeps a single certificate whatever the number of deployments', () => {
    expect(direct.plan.filter((op) => op.object === 'Certificate')).toEqual([
      {
        '@type': 'reconcile',
        object: 'Certificate',
        matchOn: ['certificate'],
        value: {
          'cert-mail': {
            certificate: { '@type': 'File', filePath: '/etc/newgate-tls/tls.crt' },
            privateKey: { '@type': 'File', filePath: '/etc/newgate-tls/tls.key' },
          },
        },
      },
    ]);
    expect(direct.singleton('SystemSettings').defaultCertificateId).toBe('#cert-mail');
  });
});

describe('outgoing mail network (D-73, D-82)', () => {
  it('gives an exit to Stalwart and Unbound only, over IPv4, at fixed addresses', () => {
    expect(direct.compose.networks['mail-out']).toEqual({
      enable_ipv6: false,
      ipam: { config: [{ subnet: '10.213.79.0/28' }] },
      driver_opts: { 'com.docker.network.bridge.name': 'ng-mail-out' },
    });
    const members = Object.entries(direct.compose.services)
      .filter(([, s]) =>
        Array.isArray(s.networks)
          ? s.networks.includes('mail-out')
          : Object.keys(s.networks ?? {}).includes('mail-out'),
      )
      .map(([name, s]) => [name, (s.networks as Record<string, unknown>)['mail-out']]);
    expect(members).toEqual([
      ['stalwart', { ipv4_address: '10.213.79.3' }],
      ['unbound', { ipv4_address: '10.213.79.2' }],
    ]);
    // Tout autre réseau de la stack reste sans sortie.
    for (const [name, network] of Object.entries(direct.compose.networks)) {
      // scan-out : la seule autre sortie, celle de freshclam (D-88), filtrée par scan-host.sh.
      if (name === 'mail-out' || name === 'scan-out' || name === 'proxy') continue;
      expect(network.internal, name).toBe(true);
    }
  });

  it('resolves through Unbound, started first, and delivers over IPv4 only', () => {
    expect(direct.singleton('DnsResolver')).toEqual({
      '@type': 'Custom',
      servers: {
        0: { protocol: 'udp', address: '10.213.79.2', port: 53 },
        1: { protocol: 'tcp', address: '10.213.79.2', port: 53 },
      },
    });
    // Ses lectures HTTPS (MTA-STS) passent par le résolveur du conteneur : Unbound aussi.
    expect(direct.service('stalwart').dns).toEqual(['10.213.79.2']);
    expect(direct.service('stalwart').depends_on?.unbound).toEqual({
      condition: 'service_healthy',
    });
    expect(direct.values('MtaRoute')).toEqual([
      expect.objectContaining({ name: 'mx', ipLookupStrategy: 'v4Only' }),
    ]);
  });

  it('runs Unbound unprivileged and read-only, from a pinned image', () => {
    const unbound = direct.service('unbound');
    expect(unbound.image).toMatch(/^klutchell\/unbound:[\d.]+@sha256:[0-9a-f]{64}$/);
    expect(unbound).toMatchObject({ user: '101:102', read_only: true, cap_drop: ['ALL'] });
    expect(unbound.volumes).toEqual(['./unbound.conf:/etc/unbound/unbound.conf:ro']);
    expect(direct.files['unbound.conf']).toContain('access-control: 10.213.79.0/28 allow');
    expect(direct.files['unbound.conf']).not.toContain('__NEWGATE_');
  });

  it('mounts the relay password only for a relay, and only in Stalwart', () => {
    const mount = '/srv/secrets/newgate-mail-relay:/run/secrets/mail-relay:ro';
    const relay = render(RELAY);
    expect(relay.service('stalwart').volumes).toContain(mount);
    expect(JSON.stringify(direct.compose)).not.toContain('mail-relay');
    expect(relay.values('MtaRoute').map((r) => r.name)).toContain('relay');
  });

  it('follows the subnet of the instance', () => {
    const moved = render({ mode: 'direct' }, { mailOutSubnet: '192.168.251.16/28' });
    expect(moved.service('unbound').networks).toEqual({
      'mail-out': { ipv4_address: '192.168.251.18' },
    });
    expect(moved.files['unbound.conf']).toContain('access-control: 192.168.251.16/28 allow');
  });
});

describe('instance without mail', () => {
  it('has no exit, no TCP route and none of the mail files', () => {
    expect(Object.keys(withoutMail)).not.toContain('unbound.conf');
    expect(Object.values(withoutMail).join('\n')).not.toMatch(
      /mail-out\b.*subnet|traefik\.tcp|klutchell|newgate-stalwart-tls:/,
    );
    const compose = parse(withoutMail['compose.yaml']) as Compose;
    expect(Object.keys(compose.networks)).toEqual([
      'db',
      'storage',
      'groupware',
      'proxy',
      'scan',
      'scan-out',
    ]);
    expect(compose.services).not.toHaveProperty('unbound');
  });
});
