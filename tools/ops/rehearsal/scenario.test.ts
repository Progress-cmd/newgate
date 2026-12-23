// Répétition de restauration (tâche 7) : les parties sans Docker du scénario.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  compareListings,
  EDGE_NETWORK,
  CONTACTS,
  EVENT_WINDOW,
  EVENTS,
  FILES,
  fingerprint,
  memorySummary,
  neighbourProbe,
  parseNeighbourProbe,
  parseMemUsage,
  parseVerifyStorage,
  PROXY_NETWORK,
  REHEARSAL_IMAGES,
  REHEARSAL_HOSTS,
  rehearsalInstance,
  TRAEFIK_PROXY_IP,
  unexpectedModes,
} from './scenario.ts';

describe('rehearsalInstance', () => {
  const instance = rehearsalInstance({ root: '/tmp/newgate-rehearsal-x1', uid: 1001, gid: 121 });

  it('replaces /srv by the rehearsal directory, owned by the current user', () => {
    expect(instance.paths).toEqual({
      data: '/tmp/newgate-rehearsal-x1/data/newgate',
      secretsDir: '/tmp/newgate-rehearsal-x1/secrets',
    });
    expect([instance.uid, instance.gid]).toEqual([1001, 121]);
  });

  it('pulls the images from the local registry, behind the rehearsal Traefik', () => {
    expect(instance.images).toEqual({ registry: 'localhost:25000', owner: 'rehearsal' });
    expect(instance.hosts).toEqual(REHEARSAL_HOSTS);
    expect(instance.traefik).toMatchObject({
      network: 'newgate-rehearsal-proxy',
      entrypoint: 'private',
      tlsOptions: 'tls13@file',
    });
    // Traefik seul, à adresse fixe sur le réseau dédié : web, voisin sur ce réseau, n'est pas cru (D-71).
    expect(instance.trustedProxies).toEqual(['10.213.78.2/32']);
  });

  it('includes the Office editor, on its own host', () => {
    expect(instance.hosts.office).toBe('office.rehearsal.test');
  });

  it('plays the server of D-71: Traefik on the shared edge and on the internal proxy network', () => {
    interface TraefikCompose {
      services: {
        traefik: { command: string[]; networks: Record<string, { ipv4_address?: string } | null> };
      };
      networks: Record<
        string,
        {
          name: string;
          internal?: boolean;
          ipam?: { config: { subnet: string; ip_range?: string }[] };
        }
      >;
    }
    const traefik = parse(
      readFileSync(
        join(import.meta.dirname, '..', '..', '..', 'infra', 'stack', 'rehearsal', 'traefik.yml'),
        'utf8',
      ),
    ) as TraefikCompose;
    expect(traefik.networks.edge).toMatchObject({ name: EDGE_NETWORK });
    expect(traefik.networks.edge?.internal ?? false).toBe(false);
    expect(traefik.networks.proxy).toMatchObject({ name: PROXY_NETWORK, internal: true });
    expect(traefik.services.traefik.networks.proxy?.ipv4_address).toBe(TRAEFIK_PROXY_IP);
    // Adresses distribuées hors de celle de Traefik : un service démarré avant lui ne la prend pas.
    expect(traefik.networks.proxy?.ipam?.config).toEqual([
      { subnet: '10.213.78.0/24', ip_range: '10.213.78.128/25' },
    ]);
    expect(TRAEFIK_PROXY_IP).toBe('10.213.78.2');
    expect(traefik.services.traefik.command).toContain(
      `--providers.docker.network=${PROXY_NETWORK}`,
    );
    // Sans journal d'accès, l'absence de trace des aperçus ne prouverait rien.
    expect(traefik.services.traefik.command).toContain('--accesslog=true');
    expect(traefik.services.traefik.command).toContain('--accesslog.format=json');
  });
});

describe('REHEARSAL_IMAGES', () => {
  it('publishes the images the stack renders, never the slow Stalwart build', () => {
    // newgate-stalwart a sa propre construction (stalwart.yml) : la CI restore ne la construit pas.
    expect(REHEARSAL_IMAGES).toEqual(['core', 'worker', 'web']);
  });
});

describe('FILES', () => {
  it('holds 40 files, split between two tenants, with empty, 5 MiB and Unicode-named files', () => {
    expect(FILES).toHaveLength(40);
    expect(FILES.filter((f) => f.owner === 'alice')).toHaveLength(20);
    expect(FILES.filter((f) => f.owner === 'bob')).toHaveLength(20);
    expect(FILES.some((f) => f.size === 0)).toBe(true);
    expect(FILES.some((f) => f.size === 5 * 1024 * 1024)).toBe(true);
    expect(FILES.some((f) => /[^\x20-\x7e]/.test(f.name))).toBe(true);
    // Un nom par propriétaire : le drive refuse deux fichiers du même nom dans un dossier.
    for (const owner of ['alice', 'bob']) {
      const names = FILES.filter((f) => f.owner === owner).map((f) => f.name.normalize('NFC'));
      expect(new Set(names).size).toBe(names.length);
    }
  });
});

describe('EVENTS and CONTACTS', () => {
  it('hold 20 events and 20 contacts per user, with Unicode, all inside the listed window', () => {
    for (const owner of ['alice', 'bob']) {
      expect(EVENTS.filter((e) => e.owner === owner)).toHaveLength(20);
      expect(CONTACTS.filter((c) => c.owner === owner)).toHaveLength(20);
    }
    expect(EVENTS.some((e) => /[^\x20-\x7e]/.test(e.title))).toBe(true);
    expect(EVENTS.some((e) => e.allDay)).toBe(true);
    expect(CONTACTS.some((c) => /[^\x20-\x7e]/.test(c.full))).toBe(true);
    for (const event of EVENTS) {
      expect(event.start >= EVENT_WINDOW.from && event.end <= EVENT_WINDOW.to).toBe(true);
      expect(event.end > event.start, event.title).toBe(true);
      // L'API veut une date seule pour une journée entière, une date et une heure sinon.
      const shape = event.allDay ? /^\d{4}-\d{2}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
      expect(
        [event.start, event.end].every((v) => shape.test(v)),
        event.title,
      ).toBe(true);
    }
    // Un titre par utilisateur : la comparaison des listes les distingue.
    for (const owner of ['alice', 'bob']) {
      const titles = EVENTS.filter((e) => e.owner === owner).map((e) => e.title);
      expect(new Set(titles).size).toBe(titles.length);
    }
  });
});

describe('fingerprint', () => {
  it('ignores the order of the lines and changes with any line', () => {
    expect(fingerprint(['b', 'a'])).toBe(fingerprint(['a', 'b']));
    expect(fingerprint(['a', 'b'])).not.toBe(fingerprint(['a', 'b ']));
    expect(fingerprint(['a\tb'])).not.toBe(fingerprint(['a', 'b']));
    expect(fingerprint(['a'])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('compareListings', () => {
  it('reports what the restored list lacks and what it has in excess', () => {
    expect(compareListings(['a', 'b', 'c'], ['a', 'c', 'd'])).toEqual({
      missing: ['b'],
      extra: ['d'],
    });
    expect(compareListings(['a'], ['a'])).toEqual({ missing: [], extra: [] });
  });
});

describe('parseMemUsage', () => {
  it('reads the used part of docker stats MemUsage, in bytes', () => {
    expect(parseMemUsage('123.5MiB / 512MiB')).toBe(Math.round(123.5 * 1024 ** 2));
    expect(parseMemUsage('1.25GiB / 2GiB')).toBe(Math.round(1.25 * 1024 ** 3));
    expect(parseMemUsage('512KiB / 64MiB')).toBe(512 * 1024);
    expect(parseMemUsage('0B / 0B')).toBe(0);
  });

  it('refuses a value it does not understand', () => {
    expect(() => parseMemUsage('n/a')).toThrow(/MemUsage/);
  });
});

describe('memorySummary', () => {
  it('lists each service and the total, in MiB', () => {
    const text = memorySummary([
      { name: 'newgate-core', bytes: 100 * 1024 ** 2 },
      { name: 'newgate-keycloak', bytes: 412.4 * 1024 ** 2 },
    ]);
    expect(text).toContain('newgate-core: 100 Mio');
    expect(text).toContain('newgate-keycloak: 412 Mio');
    expect(text).toContain('total: 512 Mio');
  });
});

describe('parseVerifyStorage', () => {
  it('reads the summary line and the issues, one JSON object per line', () => {
    const result = parseVerifyStorage({
      status: 2,
      stdout: '{"tenantId":"t1","blobId":"b1","problem":"missing"}\n',
      stderr: 'some log\n40 contenu(s) vérifié(s), 1 écart(s)\n',
    });
    expect(result).toEqual({
      status: 2,
      checked: 40,
      issues: [{ tenantId: 't1', blobId: 'b1', problem: 'missing' }],
    });
  });

  it('fails when the summary is missing', () => {
    expect(() => parseVerifyStorage({ status: 1, stdout: '', stderr: 'boom' })).toThrow(
      /verify-storage/,
    );
  });
});

describe('neighbourProbe (T21, D-71)', () => {
  // curl factice : seuls les hôtes de REACHABLE répondent.
  const probe = (script: string, reachable: string) => {
    const bin = mkdtempSync(join(tmpdir(), 'ng-probe-'));
    writeFileSync(
      join(bin, 'curl'),
      `#!/bin/sh\nfor host in ${reachable}; do case "$*" in *"$host"*) exit 0 ;; esac; done\nexit 7\n`,
    );
    chmodSync(join(bin, 'curl'), 0o755);
    const r = spawnSync('sh', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(r.status, r.stderr).toBe(0);
    return parseNeighbourProbe(r.stdout);
  };
  const targets = [
    { name: 'stalwart', url: 'http://newgate-stalwart:8080/' },
    { name: 'stalwart (IP)', url: 'http://10.213.78.5:8080/' },
    { name: 'core', url: 'http://newgate-core:3000/' },
  ];
  const control = 'https://newgate-rehearsal-traefik:8443/';

  it('reports every NewGate service a neighbour reaches, by name or by address', () => {
    expect(probe(neighbourProbe(targets, control), 'traefik 10.213.78.5 newgate-core')).toEqual({
      controlOk: true,
      reached: ['stalwart (IP)', 'core'],
    });
  });

  it('reports nothing when only Traefik answers', () => {
    expect(probe(neighbourProbe(targets, control), 'traefik')).toEqual({
      controlOk: true,
      reached: [],
    });
  });

  it('says when the probe itself reaches nothing, not even Traefik (no proof of isolation)', () => {
    expect(probe(neighbourProbe(targets, control), '')).toEqual({ controlOk: false, reached: [] });
  });
});

describe('unexpectedModes (restauration, étape 3)', () => {
  const owners = { data: '1002:1002', secrets: '1002:1002' };
  const good = [
    '700 1002:1002 /x/data/newgate/postgres',
    '700 1002:1002 /x/data/newgate/seaweedfs',
    '600 1002:1002 /x/secrets/newgate-core.env',
    '600 1002:1002 /x/secrets/newgate-seaweedfs-s3.json',
    '400 1001:1001 /x/secrets/newgate-office-proof.pem',
  ].join('\n');

  it('accepts what docs/ops/restauration.md expects, the editor key included', () => {
    expect(unexpectedModes(good, owners)).toEqual([]);
  });

  it('names every file whose mode or owner differs', () => {
    const bad = good
      .replace('400 1001:1001', '400 1002:1002')
      .replace(
        '600 1002:1002 /x/secrets/newgate-core.env',
        '644 1002:1002 /x/secrets/newgate-core.env',
      );
    expect(unexpectedModes(bad, owners)).toEqual([
      '644 1002:1002 /x/secrets/newgate-core.env (attendu : 600 1002:1002)',
      '400 1002:1002 /x/secrets/newgate-office-proof.pem (attendu : 400 1001:1001)',
    ]);
  });

  it('refuses an empty listing, or one without the editor key', () => {
    expect(unexpectedModes('', owners)).toEqual(['aucun fichier relevé']);
    expect(unexpectedModes(good.split('\n').slice(0, 4).join('\n'), owners)).toEqual([
      'newgate-office-proof.pem absente',
    ]);
  });
});
