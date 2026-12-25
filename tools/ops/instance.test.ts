// Configuration d'une instance (D-49) : valeurs propres au serveur, hors du dépôt public, sans secret.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { ROOT } from '../devstack/dev-env.ts';
import {
  DEFAULT_GROUPWARE_SUBNET,
  DEFAULT_MEMORY,
  DEFAULT_SCAN_OUT_SUBNET,
  InstanceError,
  loadInstance,
  parseInstance,
} from './instance.ts';

const EXAMPLE = join(ROOT, 'infra', 'instance.example', 'instance.yaml');

function valid(): Record<string, unknown> {
  return {
    profile: 'traefik',
    hosts: {
      app: 'newgate.example.org',
      auth: 'newgate-auth.example.org',
      dav: 'newgate-dav.example.org',
      content: 'newgate-content.example.org',
      mail: 'newgate-mail.example.org',
    },
    traefik: {
      network: 'edge',
      entrypoint: 'private',
      tlsOptions: 'tls13@file',
      hstsSeconds: 15552000,
      acmeFile: '/srv/data/traefik/acme.json',
    },
    paths: { data: '/srv/data/newgate', secretsDir: '/srv/secrets' },
    trustedProxies: ['10.213.78.2/32'],
    uid: 1000,
    gid: 1000,
    images: { registry: 'ghcr.io', owner: 'example' },
    sourceUrl: 'https://code.example.org/newgate',
  };
}

function issuesOf(raw: unknown): string[] {
  try {
    parseInstance(raw);
  } catch (error) {
    if (error instanceof InstanceError) return error.issues.map((i) => i.path);
    throw error;
  }
  return [];
}

function messageOf(raw: unknown): string {
  try {
    parseInstance(raw);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return '';
}

describe('instance configuration', () => {
  it('accepts the example shipped in infra/instance.example', () => {
    const instance = loadInstance(EXAMPLE);
    expect(instance.profile).toBe('traefik');
    expect(instance.hosts.app).toMatch(/example\.org$/);
  });

  it('reads a YAML file and fills default memory limits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'newgate-instance-'));
    const file = join(dir, 'instance.yaml');
    writeFileSync(file, stringify({ ...valid(), memory: { keycloak: '1g' } }));
    const instance = loadInstance(file);
    expect(instance.memory).toEqual({ ...DEFAULT_MEMORY, keycloak: '1g' });
    // SeaweedFS (maître, volumes, filer et S3 dans un processus) dépasse 256 Mio sous charge : la
    // répétition de restauration l'a vu redémarrer.
    expect(DEFAULT_MEMORY.seaweedfs).toBe('512m');
    // Assez pour 128 demandes compressées à la fois (mesuré) ; 64m ne tenait pas 48.
    expect(DEFAULT_MEMORY.web).toBe('128m');
  });

  it('refuses a secret-looking key and names it without its value', () => {
    const raw = { ...valid(), s3: { secretAccessKey: 'super-secret-value-123' } };
    expect(issuesOf(raw)).toContain('s3.secretAccessKey');
    expect(messageOf(raw)).not.toContain('super-secret-value-123');
    expect(issuesOf({ ...valid(), postgresPassword: 'x' })).toContain('postgresPassword');
    expect(issuesOf({ ...valid(), apiToken: 'x' })).toContain('apiToken');
  });

  it('names the key of each invalid value', () => {
    expect(
      issuesOf({
        ...valid(),
        hosts: { app: 'localhost', auth: 'a.example.org', dav: 'd.example.org' },
      }),
    ).toEqual(['hosts.app']);
    expect(issuesOf({ ...valid(), sourceUrl: 'http://code.example.org' })).toEqual(['sourceUrl']);
    expect(
      issuesOf({ ...valid(), paths: { data: 'data/newgate', secretsDir: '/srv/secrets' } }),
    ).toEqual(['paths.data']);
    expect(issuesOf({ ...valid(), memory: { core: '384 MB' } })).toEqual(['memory.core']);
    expect(issuesOf({ ...valid(), trustedProxies: ['172.18.0.0/33'] })).toEqual([
      'trustedProxies.0',
    ]);
  });

  it('trusts only the fixed address of Traefik, never a subnet where web would sit (D-71)', () => {
    expect(issuesOf({ ...valid(), trustedProxies: ['10.213.78.0/24'] })).toEqual([
      'trustedProxies.0',
    ]);
    expect(issuesOf({ ...valid(), trustedProxies: [] })).toEqual(['trustedProxies']);
  });

  it('requires its own host for CalDAV and CardDAV (D-63), and a memory limit for Stalwart', () => {
    const hosts = { ...(valid().hosts as Record<string, string>) };
    delete hosts.dav;
    expect(issuesOf({ ...valid(), hosts })).toEqual(['hosts.dav']);
    expect(
      issuesOf({
        ...valid(),
        hosts: { ...hosts, dav: 'newgate.example.org' },
      }),
    ).toEqual(['hosts.dav']);
    expect(parseInstance(valid()).memory.stalwart).toBe('384m');
    expect(DEFAULT_MEMORY.stalwart).toBe('384m');
    expect(parseInstance({ ...valid(), memory: { stalwart: '512m' } }).memory.stalwart).toBe(
      '512m',
    );
  });

  it('requires a host of its own for the messages when mail is declared, and only then (D-77)', () => {
    const { content, ...hosts } = valid().hosts as Record<string, string>;
    const mail = { domains: { primary: 'example.org' } };
    expect(content).toBeDefined();
    expect(issuesOf({ ...valid(), hosts })).toEqual([]);
    expect(issuesOf({ ...valid(), hosts, mail })).toEqual(['hosts.content']);
    for (const taken of ['app', 'auth', 'dav']) {
      expect(issuesOf({ ...valid(), hosts: { ...hosts, content: hosts[taken] }, mail })).toEqual([
        'hosts.content',
      ]);
    }
  });

  it('requires with mail a public name for the server and the certificates of Traefik (D-82)', () => {
    const { mail: name, ...hosts } = valid().hosts as Record<string, string>;
    const { acmeFile, ...traefik } = valid().traefik as Record<string, unknown>;
    const mail = { domains: { primary: 'example.org' } };
    expect([name, acmeFile]).not.toContain(undefined);
    expect(issuesOf({ ...valid(), hosts, traefik })).toEqual([]);
    expect(issuesOf({ ...valid(), hosts, mail })).toEqual(['hosts.mail']);
    expect(issuesOf({ ...valid(), traefik, mail })).toEqual(['traefik.acmeFile']);
    // Nom public (MX) : un hôte de l'instance, privé, ne peut pas le porter.
    for (const taken of ['app', 'auth', 'dav', 'content']) {
      expect(issuesOf({ ...valid(), hosts: { ...hosts, mail: hosts[taken] }, mail })).toEqual([
        'hosts.mail',
      ]);
    }
  });

  it('takes an optional host of its own for the office editor, and its memory limit (D-85)', () => {
    const hosts = valid().hosts as Record<string, string>;
    expect(parseInstance(valid()).hosts.office).toBeUndefined();
    const office = 'newgate-office.example.org';
    expect(parseInstance({ ...valid(), hosts: { ...hosts, office } }).hosts.office).toBe(office);
    for (const taken of Object.values(hosts)) {
      expect(issuesOf({ ...valid(), hosts: { ...hosts, office: taken } })).toEqual([
        'hosts.office',
      ]);
    }
    expect(DEFAULT_MEMORY.collabora).toBe('1536m');
    expect(parseInstance({ ...valid(), memory: { collabora: '2g' } }).memory.collabora).toBe('2g');
  });

  it('names one Traefik entrypoint per mail port, the public one apart (D-82)', () => {
    expect(parseInstance(valid()).traefik.mailEntrypoints).toEqual({
      smtp: 'smtp',
      submissions: 'submissions',
      submission: 'submission',
      imaps: 'imaps',
    });
    const withEntrypoints = (mailEntrypoints: Record<string, string>) => ({
      ...valid(),
      traefik: { ...(valid().traefik as object), mailEntrypoints },
    });
    expect(
      parseInstance(withEntrypoints({ smtp: 'smtp-public' })).traefik.mailEntrypoints,
    ).toMatchObject({ smtp: 'smtp-public', imaps: 'imaps' });
    expect(issuesOf(withEntrypoints({ smtp: 'imaps' }))).toEqual(['traefik.mailEntrypoints']);
    expect(issuesOf(withEntrypoints({ imaps: 'private' }))).toEqual(['traefik.mailEntrypoints']);
  });

  it('fixes the subnet of the outgoing mail network, with room for its two addresses (D-73)', () => {
    expect(parseInstance(valid()).mailOutSubnet).toBe('10.213.79.0/28');
    const at = (mailOutSubnet: string) => issuesOf({ ...valid(), mailOutSubnet });
    expect(at('192.168.251.0/29')).toEqual([]);
    expect(at('192.168.251.0/30')).toEqual(['mailOutSubnet']);
    expect(at('192.168.251.5/28')).toEqual(['mailOutSubnet']);
    expect(at('8.8.8.0/28')).toEqual(['mailOutSubnet']);
    expect(at('10.213.66.0/28')).toEqual(['mailOutSubnet']);
  });

  it('fixes the subnet of the antivirus exit network, apart from the two other fixed ones (D-88)', () => {
    expect(DEFAULT_SCAN_OUT_SUBNET).toBe('10.213.80.0/28');
    expect(parseInstance(valid()).scanOutSubnet).toBe(DEFAULT_SCAN_OUT_SUBNET);
    const at = (scanOutSubnet: string) => issuesOf({ ...valid(), scanOutSubnet });
    expect(at('192.168.251.16/28')).toEqual([]);
    expect(at('192.168.251.0/30')).toEqual(['scanOutSubnet']);
    expect(at('192.168.251.5/28')).toEqual(['scanOutSubnet']);
    expect(at('8.8.8.0/28')).toEqual(['scanOutSubnet']);
    // Les trois sous-réseaux fixes ne se chevauchent pas : le pare-feu filtre sur l'adresse.
    expect(at('10.213.79.0/28')).toEqual(['scanOutSubnet']);
    expect(at('10.213.66.0/28')).toEqual(['scanOutSubnet']);
    expect(
      issuesOf({ ...valid(), scanOutSubnet: '10.213.80.0/28', mailOutSubnet: '10.213.80.0/28' }),
    ).toEqual(['scanOutSubnet']);
  });

  it('takes the memory of clamd and freshclam, and an optional upstream resolver (D-88)', () => {
    expect(DEFAULT_MEMORY.clamd).toBe('1536m');
    expect(DEFAULT_MEMORY.freshclam).toBe('256m');
    const memory = parseInstance({ ...valid(), memory: { clamd: '2g', freshclam: '384m' } }).memory;
    expect(memory).toMatchObject({ clamd: '2g', freshclam: '384m' });
    expect(parseInstance(valid()).scanResolver).toBeUndefined();
    expect(parseInstance({ ...valid(), scanResolver: '192.168.50.53' }).scanResolver).toBe(
      '192.168.50.53',
    );
    for (const bad of ['dns.example.org', '192.168.1', '127.0.0.53', '::1', '192.168.50.53/32']) {
      expect(issuesOf({ ...valid(), scanResolver: bad }), bad).toEqual(['scanResolver']);
    }
  });

  it('refuses a resolver inside the antivirus exit network: that is the host (gateway) or the stack itself', () => {
    // La passerelle de scan-out est l'hôte : son trafic tombe sur la chaîne `input`, fermée à ce réseau.
    for (const bad of ['10.213.80.1', '10.213.80.2', '10.213.80.15']) {
      expect(issuesOf({ ...valid(), scanResolver: bad }), bad).toEqual(['scanResolver']);
    }
    expect(parseInstance({ ...valid(), scanResolver: '10.213.80.16' }).scanResolver).toBe(
      '10.213.80.16',
    );
    const custom = { ...valid(), scanOutSubnet: '192.168.250.16/28' };
    expect(issuesOf({ ...custom, scanResolver: '192.168.250.17' })).toEqual(['scanResolver']);
    expect(parseInstance({ ...custom, scanResolver: '192.168.250.33' }).scanResolver).toBe(
      '192.168.250.33',
    );
  });

  it('fixes the subnet of the groupware network, outside the default Docker pools (D-66)', () => {
    expect(DEFAULT_GROUPWARE_SUBNET).toBe('10.213.66.0/28');
    expect(parseInstance(valid()).groupwareSubnet).toBe(DEFAULT_GROUPWARE_SUBNET);
    expect(parseInstance({ ...valid(), groupwareSubnet: '192.168.250.0/28' }).groupwareSubnet).toBe(
      '192.168.250.0/28',
    );
    expect(issuesOf({ ...valid(), groupwareSubnet: '8.8.8.0/28' })).toEqual(['groupwareSubnet']);
  });

  it('lists the known profiles when the profile is unknown', () => {
    expect(issuesOf({ ...valid(), profile: 'kubernetes' })).toEqual(['profile']);
    expect(messageOf({ ...valid(), profile: 'kubernetes' })).toContain('traefik');
  });

  it('never echoes a received value in its message', () => {
    const message = messageOf({ ...valid(), hosts: { app: 'zz-unique-host', auth: 'x' } });
    expect(message).toContain('hosts.app');
    expect(message).not.toContain('zz-unique-host');
  });

  it('never echoes a value from a malformed YAML file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'newgate-instance-'));
    const file = join(dir, 'instance.yaml');
    writeFileSync(file, 'profile: traefik\nhosts: [\n  a: ZZ-TOPSECRET-VALUE\n');
    let message = '';
    try {
      loadInstance(file);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/ligne \d+/);
    expect(message).not.toContain('ZZ-TOPSECRET-VALUE');
  });

  it('refuses more secret-looking keys', () => {
    for (const key of ['dbPass', 'pwd', 'credentials', 'privateKey', 'dsn', 'cookie']) {
      expect(issuesOf({ ...valid(), [key]: 'x' })).toContain(key);
    }
  });

  it('refuses credentials embedded in a URL', () => {
    expect(issuesOf({ ...valid(), sourceUrl: 'https://user:jeton@code.example.org/x' })).toEqual([
      'sourceUrl',
    ]);
    expect(
      messageOf({ ...valid(), sourceUrl: 'https://user:jeton@code.example.org/x' }),
    ).not.toContain('jeton');
  });

  it('trusts only private addresses', () => {
    expect(issuesOf({ ...valid(), trustedProxies: ['0.0.0.0/0'] })).toEqual(['trustedProxies.0']);
    expect(issuesOf({ ...valid(), trustedProxies: ['8.8.8.8/32'] })).toEqual(['trustedProxies.0']);
    expect(issuesOf({ ...valid(), trustedProxies: ['10.0.0.2/32', '192.168.1.2/32'] })).toEqual([]);
  });

  it('requires a TLS option with the traefik profile', () => {
    const raw = valid();
    raw.traefik = { network: 'edge', entrypoint: 'private', hstsSeconds: 15552000 };
    expect(issuesOf(raw)).toEqual(['traefik.tlsOptions']);
  });

  it('refuses unsafe paths and a secrets directory inside the data directory', () => {
    const paths = (data: string, secretsDir: string) =>
      issuesOf({ ...valid(), paths: { data, secretsDir } });
    expect(paths('/', '/srv/secrets')).toEqual(['paths.data']);
    expect(paths('/srv/data/../etc', '/srv/secrets')).toEqual(['paths.data']);
    expect(paths('/srv/data/newgate', '/srv/data/newgate/secrets')).toEqual(['paths.secretsDir']);
    // Recopiés dans des scripts lancés en root et dans des montages : caractères sûrs seulement.
    for (const bad of [
      "/srv/s'x",
      '/srv/$HOME',
      '/srv/`id`',
      '/srv/a b',
      '/srv/a\nrm',
      '/srv/a:b',
    ]) {
      expect(paths(bad, '/srv/secrets'), JSON.stringify(bad)).toEqual(['paths.data']);
      expect(paths('/srv/data/newgate', bad), JSON.stringify(bad)).toEqual(['paths.secretsDir']);
    }
  });

  describe('mail section (D-73, D-74)', () => {
    const mail = () => ({
      domains: { primary: 'example.org', secondary: ['ancien.example.org'] },
      addresses: {
        francis: ['francis@example.org', 'contact@example.org', 'francis@ancien.example.org'],
        camille: ['camille@example.org'],
      },
      outbound: { mode: 'direct' },
    });

    it('reads domains, addresses per Keycloak user and the outbound mode', () => {
      const instance = parseInstance({ ...valid(), mail: mail() });
      expect(instance.mail).toEqual({
        domains: { primary: 'example.org', secondary: ['ancien.example.org'] },
        addresses: {
          francis: ['francis@example.org', 'contact@example.org', 'francis@ancien.example.org'],
          camille: ['camille@example.org'],
        },
        openTo: [],
        spaceAlertGb: 20,
        outbound: { mode: 'direct' },
      });
      expect(parseInstance(valid()).mail).toBeUndefined();
    });

    it('defaults to direct delivery, without any secondary domain or address', () => {
      const instance = parseInstance({ ...valid(), mail: { domains: { primary: 'example.org' } } });
      expect(instance.mail).toEqual({
        domains: { primary: 'example.org', secondary: [] },
        addresses: {},
        openTo: [],
        spaceAlertGb: 20,
        outbound: { mode: 'direct' },
      });
    });

    it('accepts a relay with implicit TLS, its credentials in the secrets directory', () => {
      const instance = parseInstance({
        ...valid(),
        mail: {
          ...mail(),
          outbound: { mode: 'relay', host: 'smtp.relais.example', username: 'newgate' },
        },
      });
      expect(instance.mail?.outbound).toEqual({
        mode: 'relay',
        host: 'smtp.relais.example',
        port: 465,
        username: 'newgate',
      });
    });

    it('refuses an address outside the declared domains, without echoing it', () => {
      const raw = {
        ...valid(),
        mail: { ...mail(), addresses: { francis: ['francis@autre.example'] } },
      };
      expect(issuesOf(raw)).toEqual(['mail.addresses.francis.0']);
      expect(messageOf(raw)).not.toContain('autre.example');
    });

    it('refuses an address given twice on the instance, even with another case', () => {
      const raw = {
        ...valid(),
        mail: {
          ...mail(),
          addresses: { francis: ['contact@example.org'], camille: ['Contact@Example.org'] },
        },
      };
      expect(issuesOf(raw)).toEqual(['mail.addresses.camille.0']);
    });

    it('refuses a secondary domain equal to the primary one, or to the technical domain', () => {
      expect(
        issuesOf({
          ...valid(),
          mail: { domains: { primary: 'example.org', secondary: ['example.org'] } },
        }),
      ).toEqual(['mail.domains.secondary.0']);
      expect(
        issuesOf({
          ...valid(),
          mail: { domains: { primary: 'newgate-dav.example.org' } },
        }),
      ).toEqual(['mail.domains.primary']);
    });

    it('refuses a malformed address and an unknown outbound mode', () => {
      expect(
        issuesOf({ ...valid(), mail: { ...mail(), addresses: { francis: ['pas une adresse'] } } }),
      ).toEqual(['mail.addresses.francis.0']);
      expect(issuesOf({ ...valid(), mail: { ...mail(), outbound: { mode: 'ouvert' } } })).toEqual([
        'mail.outbound.mode',
      ]);
    });
  });
});
