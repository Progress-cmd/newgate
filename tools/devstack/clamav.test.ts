// Tests statiques (aucun conteneur) : la pile de dev, les tests et clamd.conf disent la même chose (D-88, D-96).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { CLAMAV_IMAGE, CLAMD_HEALTHCHECK, CLAMD_SETTINGS, eicar } from '@newgate/testing';
import { COMPOSE_FILE, devAppEnv, LOCAL_DIR, ROOT } from './dev-env.ts';
import { DEV_CLAMAV, freshclamDockerArgs, parseClamdConf } from './clamav.ts';

interface Service {
  image: string;
  entrypoint?: string[];
  user?: string;
  read_only?: boolean;
  cap_drop?: string[];
  cap_add?: string[];
  security_opt?: string[];
  privileged?: boolean;
  ports?: string[];
  volumes?: string[];
  network_mode?: string;
  mem_limit?: string;
  cpus?: number;
  profiles?: string[];
  healthcheck?: { test: string[] };
}

const composeText = readFileSync(COMPOSE_FILE, 'utf8');
const compose = parse(composeText.replaceAll('${NEWGATE_HTTPS_PORT:-443}', '443')) as {
  services: Record<string, Service>;
  volumes: Record<string, unknown>;
};
const clamd = compose.services.clamd;
const CONF = join(ROOT, 'infra', 'services', 'clamav', 'clamd.conf');

describe('clamd in the dev stack', () => {
  it('cites the same image and the same settings as dev.yml, clamav.ts and clamd.conf', () => {
    expect(CLAMAV_IMAGE).toMatch(/^clamav\/clamav:1\.4\.7_base@sha256:[0-9a-f]{64}$/);
    expect(clamd?.image).toBe(CLAMAV_IMAGE);
    expect(parseClamdConf(readFileSync(CONF, 'utf8'))).toEqual(CLAMD_SETTINGS);
  });

  it('carries the settings of D-88', () => {
    expect(CLAMD_SETTINGS).toMatchObject({
      AlertEncryptedArchive: 'yes',
      AlertEncryptedDoc: 'no',
      AlertOLE2Macros: 'no',
      AlertExceedsMax: 'yes',
      AlertBrokenExecutables: 'no',
      DetectPUA: 'no',
      StreamMaxLength: '1024M',
      MaxFileSize: '1024M',
      MaxScanSize: '2048M',
      MaxRecursion: '16',
      MaxFiles: '10000',
      MaxScanTime: '300000',
      HeuristicAlerts: 'yes',
      HeuristicScanPrecedence: 'no',
      BytecodeSecurity: 'TrustSigned',
      BytecodeUnsigned: 'no',
      MaxThreads: '2',
      LogClean: 'no',
      ConcurrentDatabaseReload: 'no',
      SelfCheck: '3600',
      ScanImageFuzzyHash: 'no',
    });
    expect(CLAMD_SETTINGS).not.toHaveProperty('VirusEvent');
    expect(CLAMD_SETTINGS).not.toHaveProperty('OnAccess');
    expect(CLAMD_SETTINGS).not.toHaveProperty('LogFile');
  });

  it('runs unprivileged, read-only, without capability, on a loopback port only', () => {
    expect(clamd?.user).toBe('100:101');
    expect(clamd?.read_only).toBe(true);
    expect(clamd?.cap_drop).toEqual(['ALL']);
    expect(clamd?.cap_add).toBeUndefined();
    expect(clamd?.privileged).toBeUndefined();
    expect(clamd?.network_mode).toBeUndefined();
    expect(clamd?.security_opt).toContain('no-new-privileges:true');
    expect(clamd?.ports).toEqual([`127.0.0.1:${String(DEV_CLAMAV.port)}:3310`]);
    expect(clamd?.mem_limit).toBe('1536m');
    expect(clamd?.cpus).toBe(1);
  });

  it('starts clamd itself (not the image init) and clears its temporary directory', () => {
    const entry = clamd?.entrypoint?.join(' ') ?? '';
    expect(entry).toContain('exec clamd --foreground');
    expect(entry).toContain('/var/log/clamav');
    expect(entry).not.toContain('/init');
  });

  it('reads the signatures and the configuration read-only, with a disk volume for the temporaries', () => {
    expect(clamd?.volumes).toContain('../services/clamav/clamd.conf:/etc/clamav/clamd.conf:ro');
    expect(clamd?.volumes).toContain(`${DEV_CLAMAV.signaturesCompose}:/var/lib/clamav:ro`);
    expect(clamd?.volumes).toContain('clamd-tmp:/var/log/clamav');
    expect(compose.volumes).toHaveProperty('clamd-tmp');
  });

  it('is healthy only when it detects EICAR, never on PING', () => {
    const test = clamd?.healthcheck?.test ?? [];
    expect(test[0]).toBe('CMD-SHELL');
    // Compose lit `$$` comme un `$` littéral : chaque `$` du script y est doublé.
    expect(test[1]?.trimEnd()).toBe(CLAMD_HEALTHCHECK.replaceAll('$', '$$$$'));
    expect(CLAMD_HEALTHCHECK).toContain('INSTREAM');
    expect(CLAMD_HEALTHCHECK).toContain('FOUND');
    expect(CLAMD_HEALTHCHECK).not.toMatch(/PING|VERSION/);
  });

  it('never writes EICAR in clear in the repository files it owns', () => {
    const text = eicar().toString('latin1');
    for (const file of [
      COMPOSE_FILE,
      CONF,
      join(ROOT, 'packages', 'testing', 'src', 'eicar.ts'),
      join(ROOT, 'packages', 'testing', 'src', 'clamav.ts'),
    ]) {
      expect(readFileSync(file, 'latin1')).not.toContain(text);
      expect(readFileSync(file, 'latin1')).not.toContain('EICAR-STANDARD-ANTIVIRUS-TEST-FILE!');
    }
  });

  it('is not part of the default profile requirements of other services', () => {
    expect(clamd?.profiles).toBeUndefined();
    for (const [name, service] of Object.entries(compose.services)) {
      if (name !== 'clamd') expect(JSON.stringify(service)).not.toContain('clamd');
    }
  });
});

describe('parseClamdConf', () => {
  it('reads settings and skips comments and blank lines', () => {
    expect(parseClamdConf('# c\n\nFoo bar baz\n  Qux 1  \n')).toEqual({ Foo: 'bar baz', Qux: '1' });
  });

  it('refuses a line without a value instead of truncating its key', () => {
    expect(() => parseClamdConf('Foreground yes\nTCPSocke\n')).toThrow(/TCPSocke/);
  });
});

describe('freshclamDockerArgs (poste seulement, D-96)', () => {
  const args = freshclamDockerArgs({ uid: 1000, gid: 1000 });

  it('runs the pinned image one-shot, read-only, without capability, as the host user', () => {
    expect(args).toContain(CLAMAV_IMAGE);
    expect(args.join(' ')).toContain('--read-only');
    expect(args.join(' ')).toContain('--cap-drop ALL');
    expect(args.join(' ')).toContain('--user 1000:1000');
    expect(args.join(' ')).toContain('--entrypoint freshclam');
  });

  it('writes the signatures to the local directory, outside Git', () => {
    expect(args.join(' ')).toContain(`${join(LOCAL_DIR, 'clamav-db')}:/var/lib/clamav`);
    expect(DEV_CLAMAV.officialDir).toBe(join(LOCAL_DIR, 'clamav-db'));
  });
});

describe('the worker on the dev stack (D-89)', () => {
  it('reaches clamd on the published port and the scan role of drive', () => {
    const env = devAppEnv();
    expect(env.NEWGATE_CLAMD_URL).toBe(DEV_CLAMAV.url);
    expect(env.NEWGATE_WORKER_DATABASE_URL_DRIVE).toContain('ngw_drive');
  });
});
