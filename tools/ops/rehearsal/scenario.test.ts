// Répétition de restauration (tâche 7) : les parties sans Docker du scénario.
import { describe, expect, it } from 'vitest';
import {
  FILES,
  memorySummary,
  parseMemUsage,
  parseVerifyStorage,
  REHEARSAL_IMAGES,
  REHEARSAL_HOSTS,
  rehearsalInstance,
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
      network: 'newgate-rehearsal-edge',
      entrypoint: 'private',
      tlsOptions: 'tls13@file',
    });
    expect(instance.trustedProxies).toEqual(['10.213.77.0/24']);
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
