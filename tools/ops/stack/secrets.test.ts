// secrets.sh, rendu dans la stack : génère sur le serveur un fichier de secrets par service (mode
// 600), sans jamais les afficher ni les écraser. Les secrets ne quittent pas le serveur.
import { spawnSync } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalJWKSet, importJWK, jwtVerify, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleInstance, withOffice } from './fixtures.ts';
import { MODULES, OFFICE_PROOF_KEY_FILE, renderSecretsScript, SECRET_FILES } from './secrets.ts';

function run(secretsDir: string, office = false, path = process.env.PATH ?? '') {
  const instance = parseInstance({
    ...(office ? withOffice() : exampleInstance()),
    paths: { data: '/srv/data/newgate', secretsDir },
  });
  const script = join(mkdtempSync(join(tmpdir(), 'ng-secrets-script-')), 'secrets.sh');
  // chown impossible hors root : le test le désactive, le script réel l'exige.
  writeFileSync(script, renderSecretsScript(instance), { mode: 0o755 });
  return spawnSync('sh', [script], {
    encoding: 'utf8',
    env: { ...process.env, PATH: path, NEWGATE_SECRETS_SKIP_CHOWN: '1' },
  });
}

function envOf(file: string): Record<string, string> {
  return Object.fromEntries(
    readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l !== '' && !l.startsWith('#'))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

const snapshot = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir).map((name) => {
      const { mode, mtimeMs, ino } = statSync(join(dir, name));
      return [name, { mode, mtimeMs, ino, text: readFileSync(join(dir, name), 'latin1') }];
    }),
  );

describe('secrets.sh', () => {
  it('writes every expected key, one file per service, mode 600, and prints no value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    const result = run(dir);
    expect(result.status).toBe(0);
    for (const [file, keys] of Object.entries(SECRET_FILES)) {
      const path = join(dir, file);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      if (file.endsWith('.env')) expect(Object.keys(envOf(path)).sort()).toEqual([...keys].sort());
    }
    expect(readdirSync(dir).sort()).toEqual(Object.keys(SECRET_FILES).sort());
    const core = envOf(join(dir, 'newgate-core.env'));
    const admin = envOf(join(dir, 'newgate-admin.env'));
    for (const value of [...Object.values(core), ...Object.values(admin)]) {
      expect(result.stdout + result.stderr).not.toContain(value);
    }
  });

  it('keeps the same passwords wherever two services share a role', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    const core = envOf(join(dir, 'newgate-core.env'));
    const worker = envOf(join(dir, 'newgate-worker.env'));
    const admin = envOf(join(dir, 'newgate-admin.env'));
    const postgres = envOf(join(dir, 'newgate-postgres.env'));
    const keycloak = envOf(join(dir, 'newgate-keycloak.env'));
    const password = (url: string | undefined) => decodeURIComponent(new URL(url ?? '').password);
    expect(password(core.NEWGATE_DATABASE_URL_DRIVE)).toBe(admin.NEWGATE_PG_PASSWORD_DRIVE);
    // Rôle d'analyse (D-89) : `admin migrate` le crée avec ce mot de passe, le worker s'y connecte avec.
    expect(new URL(worker.NEWGATE_WORKER_DATABASE_URL_DRIVE ?? '').username).toBe('ngw_drive');
    expect(password(worker.NEWGATE_WORKER_DATABASE_URL_DRIVE)).toBe(
      admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE,
    );
    expect(admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE).toMatch(/^[A-Za-z0-9]{43}$/);
    // Un seul module a un rôle d'analyse, et ce n'est pas le rôle du drive ni celui de son relais.
    expect(admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE).not.toBe(admin.NEWGATE_PG_PASSWORD_DRIVE);
    expect(admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE).not.toBe(admin.NEWGATE_PG_RELAY_PASSWORD_DRIVE);
    expect(Object.keys(worker).filter((k) => k.startsWith('NEWGATE_WORKER_DATABASE_URL_'))).toEqual(
      ['NEWGATE_WORKER_DATABASE_URL_DRIVE'],
    );
    expect(Object.keys(admin).filter((k) => k.startsWith('NEWGATE_PG_WORKER_PASSWORD_'))).toEqual([
      'NEWGATE_PG_WORKER_PASSWORD_DRIVE',
    ]);
    // admin health et admin drive scan-backfill (D-91, D-93) : l'accès au drive et le relais, dans admin.
    expect(admin.NEWGATE_RELAY_DATABASE_URL_DRIVE).toBe(worker.NEWGATE_RELAY_DATABASE_URL_DRIVE);
    expect(password(worker.NEWGATE_RELAY_DATABASE_URL_DRIVE)).toBe(
      admin.NEWGATE_PG_RELAY_PASSWORD_DRIVE,
    );
    expect(core.NEWGATE_DATABASE_URL_TENANCY).toBe(admin.NEWGATE_DATABASE_URL_TENANCY);
    // admin events failed (D-91) : même rôle relais ngr_<module> que le worker, même valeur.
    for (const m of MODULES.map((x) => x.toUpperCase())) {
      expect(admin[`NEWGATE_RELAY_DATABASE_URL_${m}`], m).toBe(
        worker[`NEWGATE_RELAY_DATABASE_URL_${m}`],
      );
      expect(admin[`NEWGATE_RELAY_DATABASE_URL_${m}`], m).toMatch(/^postgres:\/\/ngr_/);
    }
    // admin mail-addresses (D-74) : utilisateur NewGate et compte mail d'un utilisateur Keycloak.
    expect(admin.NEWGATE_DATABASE_URL_IDENTITY).toBe(core.NEWGATE_DATABASE_URL_IDENTITY);
    expect(admin.NEWGATE_DATABASE_URL_MAIL).toBe(core.NEWGATE_DATABASE_URL_MAIL);
    expect(password(admin.NEWGATE_PG_SUPERUSER_URL)).toBe(postgres.POSTGRES_PASSWORD);
    expect(keycloak.KC_DB_PASSWORD).toBe(admin.NEWGATE_PG_KEYCLOAK_PASSWORD);
    expect(keycloak.NEWGATE_ADMIN_CLIENT_SECRET).toBe(admin.NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET);
    expect(core.NEWGATE_S3_SECRET_ACCESS_KEY).toBe(worker.NEWGATE_S3_SECRET_ACCESS_KEY);
    const s3 = readFileSync(join(dir, 'newgate-seaweedfs-s3.json'), 'utf8');
    expect(s3).toContain(core.NEWGATE_S3_SECRET_ACCESS_KEY);
    expect(core.NEWGATE_S3_SECRET_ACCESS_KEY).toMatch(/^[A-Za-z0-9]{43,}$/);
  });

  it('gives core and worker an S3 identity limited to the bucket, the admin one only to admin', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    const core = envOf(join(dir, 'newgate-core.env'));
    const admin = envOf(join(dir, 'newgate-admin.env'));
    expect(admin.NEWGATE_S3_ACCESS_KEY_ID).not.toBe(core.NEWGATE_S3_ACCESS_KEY_ID);
    expect(admin.NEWGATE_S3_SECRET_ACCESS_KEY).not.toBe(core.NEWGATE_S3_SECRET_ACCESS_KEY);
    const { identities } = JSON.parse(
      readFileSync(join(dir, 'newgate-seaweedfs-s3.json'), 'utf8'),
    ) as { identities: { credentials: { accessKey: string }[]; actions: string[] }[] };
    const of = (key: string | undefined) =>
      identities.find((i) => i.credentials.some((c) => c.accessKey === key))?.actions;
    expect(of(core.NEWGATE_S3_ACCESS_KEY_ID)).toEqual([
      'Read:newgate',
      'Write:newgate',
      'List:newgate',
      'Tagging:newgate',
    ]);
    expect(of(admin.NEWGATE_S3_ACCESS_KEY_ID)).toContain('Admin');
  });

  it('draws the Stalwart role and the ES256 key of derived tokens on the server (D-66, D-69)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    const result = run(dir);
    expect(result.status).toBe(0);
    const stalwart = envOf(join(dir, 'newgate-stalwart.env'));
    const admin = envOf(join(dir, 'newgate-admin.env'));
    const core = envOf(join(dir, 'newgate-core.env'));
    expect(stalwart.STALWART_DB_PASSWORD).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(admin.NEWGATE_PG_STALWART_PASSWORD).toBe(stalwart.STALWART_DB_PASSWORD);

    // Valeur entre apostrophes : docker compose la lit telle quelle, guillemets du JSON compris.
    const raw = core.NEWGATE_STALWART_TOKEN_KEY ?? '';
    expect(raw).toMatch(/^'\{.*\}'$/);
    const jwk = JSON.parse(raw.slice(1, -1)) as Record<string, string>;
    expect(jwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256' });
    expect(jwk.kid).toMatch(/^newgate-[A-Za-z0-9]{16}$/);
    expect(result.stdout + result.stderr).not.toContain(jwk.d);

    // La clé publique publiée vérifie un jeton signé par la clé privée de core ; elle seule sort.
    const jwks = JSON.parse(readFileSync(join(dir, 'newgate-stalwart-jwks.json'), 'utf8')) as {
      keys: Record<string, string>[];
    };
    expect(jwks.keys).toHaveLength(1);
    expect(jwks.keys[0]).not.toHaveProperty('d');
    expect(jwks.keys[0]).toMatchObject({ kid: jwk.kid, x: jwk.x, y: jwk.y, use: 'sig' });
    const token = await new SignJWT({ sub: 'alice' })
      .setProtectedHeader({ alg: 'ES256', kid: jwk.kid ?? '' })
      .sign(await importJWK(jwk, 'ES256'));
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks));
    expect(payload.sub).toBe('alice');
  });

  it('draws new values on each installation', () => {
    const a = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    const b = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(a).status).toBe(0);
    expect(run(b).status).toBe(0);
    expect(readFileSync(join(a, 'newgate-admin.env'), 'utf8')).not.toBe(
      readFileSync(join(b, 'newgate-admin.env'), 'utf8'),
    );
  });

  it('never overwrites existing secrets: a complete instance is left as it is', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    const before = snapshot(dir);
    const again = run(dir);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toContain('complets');
    expect(snapshot(dir)).toEqual(before);
  });

  it('refuses a part of the files without writing anything, office editor or not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    rmSync(join(dir, 'newgate-core.env'));
    const before = snapshot(dir);
    const again = run(dir);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('newgate-core.env');
    expect(snapshot(dir)).toEqual(before);
  });

  it('creates the directory in mode 700, but leaves the mode of an existing one', () => {
    const fresh = join(mkdtempSync(join(tmpdir(), 'ng-secrets-')), 'secrets');
    expect(run(fresh).status).toBe(0);
    expect(statSync(fresh).mode & 0o777).toBe(0o700);

    // Le dossier des secrets du serveur est partagé avec d'autres stacks : son mode est le leur.
    const shared = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    chmodSync(shared, 0o750);
    expect(run(shared).status).toBe(0);
    expect(statSync(shared).mode & 0o777).toBe(0o750);
  });
});

describe('secrets.sh with the office editor (D-85)', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'ng-secrets-'));
  /** Une instance d'avant l'éditeur : l'accès de admin au drive n'y est pas. */
  const withoutDriveAccess = (dir: string) => {
    const admin = join(dir, 'newgate-admin.env');
    writeFileSync(
      admin,
      readFileSync(admin, 'utf8')
        .split('\n')
        .filter((l) => !l.startsWith('NEWGATE_DATABASE_URL_DRIVE='))
        .join('\n'),
    );
  };
  const expectComplete = (dir: string) => {
    expect(readdirSync(dir).sort()).toEqual(
      [...Object.keys(SECRET_FILES), OFFICE_PROOF_KEY_FILE].sort(),
    );
    const key = join(dir, OFFICE_PROOF_KEY_FILE);
    expect(statSync(key).mode & 0o777).toBe(0o400);
    // Même forme que la clé de dev, que Collabora accepte : RSA 2048, PEM PKCS#1.
    const pem = readFileSync(key, 'utf8');
    expect(pem).toMatch(/^-----BEGIN RSA PRIVATE KEY-----\n/);
    expect(createPrivateKey(pem).asymmetricKeyDetails?.modulusLength).toBe(2048);
    const admin = envOf(join(dir, 'newgate-admin.env'));
    const core = envOf(join(dir, 'newgate-core.env'));
    expect(admin.NEWGATE_DATABASE_URL_DRIVE).toBe(core.NEWGATE_DATABASE_URL_DRIVE);
    expect(statSync(join(dir, 'newgate-admin.env')).mode & 0o777).toBe(0o600);
  };

  it('draws the proof key and gives admin the drive database on a new instance', () => {
    const dir = fresh();
    const result = run(dir, true);
    expect(result.status, result.stderr).toBe(0);
    expectComplete(dir);
  });

  it('completes an existing instance without touching its other secrets, then changes nothing', () => {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    withoutDriveAccess(dir);
    const before = snapshot(dir);
    const result = run(dir, true);
    expect(result.status, result.stderr).toBe(0);
    expectComplete(dir);
    const after = snapshot(dir);
    for (const name of Object.keys(before).filter((n) => n !== 'newgate-admin.env')) {
      expect(after[name], name).toEqual(before[name]);
    }
    const [line = '', ...rest] = (after['newgate-admin.env']?.text ?? '')
      .replace(before['newgate-admin.env']?.text ?? '', '')
      .split('\n');
    expect(line).toMatch(/^NEWGATE_DATABASE_URL_DRIVE=/);
    expect(rest).toEqual(['']);
    const admin = envOf(join(dir, 'newgate-admin.env'));
    expect(result.stdout + result.stderr).not.toContain(admin.NEWGATE_PG_PASSWORD_DRIVE);

    expect(run(dir, true).status).toBe(0);
    expect(snapshot(dir)).toEqual(after);
  });

  it('adds the relay URLs of admin events to an instance that lacks them, then changes nothing (D-91)', () => {
    const dir = fresh();
    expect(run(dir, true).status).toBe(0);
    const adminPath = join(dir, 'newgate-admin.env');
    const full = readFileSync(adminPath, 'utf8');
    const worker = envOf(join(dir, 'newgate-worker.env'));
    // Instance en service avant D-91 : ni l'URL de relais du drive ni celle du mail.
    writeFileSync(
      adminPath,
      full
        .split('\n')
        .filter((l) => !/^NEWGATE_RELAY_DATABASE_URL_(DRIVE|MAIL)=/.test(l))
        .join('\n'),
    );
    const before = snapshot(dir);
    const result = run(dir, true);
    expect(result.status, result.stderr).toBe(0);
    const admin = envOf(adminPath);
    expect(admin.NEWGATE_RELAY_DATABASE_URL_DRIVE).toBe(worker.NEWGATE_RELAY_DATABASE_URL_DRIVE);
    expect(admin.NEWGATE_RELAY_DATABASE_URL_MAIL).toBe(worker.NEWGATE_RELAY_DATABASE_URL_MAIL);
    const after = snapshot(dir);
    for (const name of Object.keys(before).filter((n) => n !== 'newgate-admin.env')) {
      expect(after[name], name).toEqual(before[name]);
    }
    expect(statSync(adminPath).mode & 0o777).toBe(0o600);
    expect(result.stdout + result.stderr).not.toContain(admin.NEWGATE_PG_RELAY_PASSWORD_DRIVE);
    expect(run(dir, true).status).toBe(0);
    expect(snapshot(dir)).toEqual(after);
  });

  it('adds its line after a file edited by hand without a final newline', () => {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    withoutDriveAccess(dir);
    const admin = join(dir, 'newgate-admin.env');
    const text = readFileSync(admin, 'utf8').trimEnd();
    writeFileSync(admin, text);
    expect(run(dir, true).status).toBe(0);
    expect(readFileSync(admin, 'utf8').startsWith(`${text}\nNEWGATE_DATABASE_URL_DRIVE=`)).toBe(
      true,
    );
  });

  it('refuses a part of the base files, or a key without them, and writes nothing', () => {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    rmSync(join(dir, 'newgate-core.env'));
    const before = snapshot(dir);
    const partial = run(dir, true);
    expect(partial.status).toBe(1);
    expect(partial.stderr).toContain('newgate-core.env');
    expect(snapshot(dir)).toEqual(before);

    const alone = fresh();
    writeFileSync(join(alone, OFFICE_PROOF_KEY_FILE), 'x');
    const orphan = run(alone, true);
    expect(orphan.status).toBe(1);
    expect(orphan.stderr).toContain(OFFICE_PROOF_KEY_FILE);
    expect(readdirSync(alone)).toEqual([OFFICE_PROOF_KEY_FILE]);
  });

  it('refuses an empty key or a password it cannot put in an address, naming the file', () => {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    withoutDriveAccess(dir);
    const admin = join(dir, 'newgate-admin.env');
    const text = readFileSync(admin, 'utf8');
    writeFileSync(admin, text.replace(/^(NEWGATE_PG_PASSWORD_DRIVE=).*$/m, '$1dev@mot/passe'));
    const password = run(dir, true);
    expect(password.status).toBe(1);
    expect(password.stderr).toContain('NEWGATE_PG_PASSWORD_DRIVE');
    expect(password.stderr).not.toContain('dev@mot');
    expect(readdirSync(dir).sort()).toEqual(Object.keys(SECRET_FILES).sort());

    writeFileSync(admin, text);
    writeFileSync(join(dir, OFFICE_PROOF_KEY_FILE), '');
    const empty = run(dir, true);
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain(OFFICE_PROOF_KEY_FILE);
  });

  it('leaves nothing half written when it stops in the middle, and finishes when run again', () => {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    // openssl factice : écrit un début de clé, puis échoue.
    const bin = mkdtempSync(join(tmpdir(), 'ng-bin-'));
    writeFileSync(
      join(bin, 'openssl'),
      '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = -out ] && echo début >"$2"; shift; done\nexit 1\n',
      { mode: 0o755 },
    );
    expect(run(dir, true, `${bin}:${process.env.PATH ?? ''}`).status).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(Object.keys(SECRET_FILES).sort());
    expect(run(dir, true).status).toBe(0);
    expectComplete(dir);
  });
});

describe('secrets.sh with the database of the email module (D-106)', () => {
  const EMAIL = /^NEWGATE_[A-Z_]+_EMAIL=/;
  const FILES = ['newgate-admin.env', 'newgate-core.env', 'newgate-worker.env'] as const;
  const password = (url: string | undefined) => decodeURIComponent(new URL(url ?? '').password);
  /** Une instance en service avant D-106 : le module n'avait ni rôle ni base. */
  function legacy(files: readonly string[] = FILES) {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    for (const name of files) {
      const lines = readFileSync(join(dir, name), 'utf8').split('\n');
      writeFileSync(join(dir, name), lines.filter((line) => !EMAIL.test(line)).join('\n'));
    }
    return dir;
  }
  function expectAgreement(dir: string) {
    const [admin = {}, core = {}, worker = {}] = FILES.map((name) => envOf(join(dir, name)));
    expect(admin.NEWGATE_PG_PASSWORD_EMAIL).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(admin.NEWGATE_PG_RELAY_PASSWORD_EMAIL).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(admin.NEWGATE_PG_RELAY_PASSWORD_EMAIL).not.toBe(admin.NEWGATE_PG_PASSWORD_EMAIL);
    expect(new URL(core.NEWGATE_DATABASE_URL_EMAIL ?? '').username).toBe('ng_email');
    expect(password(core.NEWGATE_DATABASE_URL_EMAIL)).toBe(admin.NEWGATE_PG_PASSWORD_EMAIL);
    expect(new URL(worker.NEWGATE_RELAY_DATABASE_URL_EMAIL ?? '').username).toBe('ngr_email');
    expect(password(worker.NEWGATE_RELAY_DATABASE_URL_EMAIL)).toBe(
      admin.NEWGATE_PG_RELAY_PASSWORD_EMAIL,
    );
    expect(admin.NEWGATE_RELAY_DATABASE_URL_EMAIL).toBe(worker.NEWGATE_RELAY_DATABASE_URL_EMAIL);
    return admin;
  }

  it('gives an existing instance the two roles, changes nothing else, then nothing at all', () => {
    const dir = legacy();
    const before = snapshot(dir);
    const result = run(dir);
    expect(result.status, result.stderr).toBe(0);
    const admin = expectAgreement(dir);
    const after = snapshot(dir);
    for (const name of Object.keys(before)) {
      const [was, is] = [before[name]?.text ?? '', after[name]?.text ?? ''];
      expect(is.startsWith(was), name).toBe(true);
      expect(
        is
          .slice(was.length)
          .split('\n')
          .filter((line) => line !== '' && !EMAIL.test(line)),
      ).toEqual([]);
      expect(after[name]?.mode, name).toBe(before[name]?.mode);
    }
    expect(result.stdout + result.stderr).not.toContain(admin.NEWGATE_PG_PASSWORD_EMAIL);
    expect(result.stdout).toContain('NEWGATE_DATABASE_URL_EMAIL');
    expect(run(dir).status).toBe(0);
    expect(snapshot(dir)).toEqual(after);
  });

  it('finishes a completion cut after the administration file, with the same passwords', () => {
    const dir = legacy(['newgate-core.env', 'newgate-worker.env']);
    const before = snapshot(dir)['newgate-admin.env'];
    expect(run(dir).status).toBe(0);
    expectAgreement(dir);
    expect(snapshot(dir)['newgate-admin.env']).toEqual(before);
  });

  it('refuses an address without its password, and writes nothing', () => {
    const dir = legacy(['newgate-admin.env']);
    const before = snapshot(dir);
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NEWGATE_PG_PASSWORD_EMAIL');
    expect(snapshot(dir)).toEqual(before);
  });
});

describe('secrets.sh with the antivirus (D-88, D-89)', () => {
  const fresh = () => mkdtempSync(join(tmpdir(), 'ng-secrets-'));
  const WORKER_URL = /^NEWGATE_WORKER_DATABASE_URL_DRIVE=/m;
  const WORKER_PASSWORD = /^NEWGATE_PG_WORKER_PASSWORD_DRIVE=/m;
  const without = (file: string, pattern: RegExp) => {
    const text = readFileSync(file, 'utf8');
    writeFileSync(
      file,
      text
        .split('\n')
        .filter((line) => !pattern.test(line))
        .join('\n'),
    );
  };
  const password = (url: string | undefined) => decodeURIComponent(new URL(url ?? '').password);

  /** Une instance en service avant D-88 : sans rôle d'analyse, ni dans admin, ni dans le worker. */
  function legacy() {
    const dir = fresh();
    expect(run(dir).status).toBe(0);
    without(join(dir, 'newgate-admin.env'), WORKER_PASSWORD);
    without(join(dir, 'newgate-worker.env'), WORKER_URL);
    return dir;
  }

  it('adds the analysis role to an existing instance, with one password, and nothing else changes', () => {
    const dir = legacy();
    const before = snapshot(dir);
    const result = run(dir);
    expect(result.status, result.stderr).toBe(0);
    const admin = envOf(join(dir, 'newgate-admin.env'));
    const worker = envOf(join(dir, 'newgate-worker.env'));
    expect(admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE).toMatch(/^[A-Za-z0-9]{43}$/);
    expect(password(worker.NEWGATE_WORKER_DATABASE_URL_DRIVE)).toBe(
      admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE,
    );
    expect(worker.NEWGATE_WORKER_DATABASE_URL_DRIVE).toMatch(
      /^postgres:\/\/ngw_drive:[A-Za-z0-9]{43}@newgate-postgres:5432\/newgate$/,
    );
    const after = snapshot(dir);
    for (const name of Object.keys(before).filter(
      (n) => !n.endsWith('-admin.env') && n !== 'newgate-worker.env',
    )) {
      expect(after[name], name).toEqual(before[name]);
    }
    // Seules les lignes ajoutées en fin de fichier : le reste est octet pour octet celui d'avant.
    for (const [name, key] of [
      ['newgate-admin.env', 'NEWGATE_PG_WORKER_PASSWORD_DRIVE'],
      ['newgate-worker.env', 'NEWGATE_WORKER_DATABASE_URL_DRIVE'],
    ] as const) {
      const added = (after[name]?.text ?? '').replace(before[name]?.text ?? '', '');
      expect(added, name).toMatch(new RegExp(`^${key}=\\S+\\n$`));
      expect(after[name]?.mode, name).toBe(before[name]?.mode);
      expect((after[name]?.mode ?? 0) & 0o777, name).toBe(0o600);
    }
    // Ni mot de passe ni adresse ne sortent.
    expect(result.stdout + result.stderr).not.toContain(admin.NEWGATE_PG_WORKER_PASSWORD_DRIVE);
    expect(result.stdout).toContain('NEWGATE_PG_WORKER_PASSWORD_DRIVE');
    expect(result.stdout).toContain('NEWGATE_WORKER_DATABASE_URL_DRIVE');

    expect(run(dir).status).toBe(0);
    expect(snapshot(dir)).toEqual(after);
  });

  it('derives the address of the worker from the password of admin when only the address is missing', () => {
    const dir = legacy();
    // Coupée entre les deux fichiers : admin a reçu son mot de passe, le worker n'a pas encore son adresse.
    const adminPath = join(dir, 'newgate-admin.env');
    const text = readFileSync(adminPath, 'utf8');
    writeFileSync(
      adminPath,
      `${text}NEWGATE_PG_WORKER_PASSWORD_DRIVE=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG\n`,
    );
    expect(run(dir).status).toBe(0);
    const worker = envOf(join(dir, 'newgate-worker.env'));
    expect(password(worker.NEWGATE_WORKER_DATABASE_URL_DRIVE)).toBe(
      'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
    );
    expect(readFileSync(adminPath, 'utf8')).toBe(
      `${text}NEWGATE_PG_WORKER_PASSWORD_DRIVE=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG\n`,
    );
  });

  it('refuses an address without its password, rather than drawing a password that would not match', () => {
    const dir = legacy();
    const workerPath = join(dir, 'newgate-worker.env');
    writeFileSync(
      workerPath,
      `${readFileSync(workerPath, 'utf8')}NEWGATE_WORKER_DATABASE_URL_DRIVE=postgres://ngw_drive:x@h/n\n`,
    );
    const before = snapshot(dir);
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NEWGATE_PG_WORKER_PASSWORD_DRIVE');
    expect(snapshot(dir)).toEqual(before);
  });

  it('refuses a password it cannot put in an address, naming the key and never the value', () => {
    const dir = legacy();
    const adminPath = join(dir, 'newgate-admin.env');
    writeFileSync(
      adminPath,
      `${readFileSync(adminPath, 'utf8')}NEWGATE_PG_WORKER_PASSWORD_DRIVE=dev@mot/passe\n`,
    );
    const result = run(dir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('NEWGATE_PG_WORKER_PASSWORD_DRIVE');
    expect(result.stderr).not.toContain('dev@mot');
    expect(readFileSync(join(dir, 'newgate-worker.env'), 'utf8')).not.toMatch(WORKER_URL);
  });

  it('completes the office editor and the analysis role together on an instance with both missing', () => {
    const dir = legacy();
    const result = run(dir, true);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(dir, 'newgate-worker.env'), 'utf8')).toMatch(WORKER_URL);
    expect(readFileSync(join(dir, 'newgate-admin.env'), 'utf8')).toMatch(WORKER_PASSWORD);
    expect(readdirSync(dir).sort()).toEqual(
      [...Object.keys(SECRET_FILES), OFFICE_PROOF_KEY_FILE].sort(),
    );
  });

  it('keeps the push probe of the unit out of the generated files: it is written by hand', () => {
    expect(Object.keys(SECRET_FILES)).not.toContain('newgate-scan-push.url');
  });
});
