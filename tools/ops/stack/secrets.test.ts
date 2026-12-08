// secrets.sh, rendu dans la stack : génère sur le serveur un fichier de secrets par service (mode
// 600), sans jamais les afficher ni les écraser. Les secrets ne quittent pas le serveur.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleInstance } from './fixtures.ts';
import { renderSecretsScript, SECRET_FILES } from './secrets.ts';

function run(secretsDir: string) {
  const instance = parseInstance({
    ...exampleInstance(),
    paths: { data: '/srv/data/newgate', secretsDir },
  });
  const script = join(mkdtempSync(join(tmpdir(), 'ng-secrets-script-')), 'secrets.sh');
  // chown impossible hors root : le test le désactive, le script réel l'exige.
  writeFileSync(script, renderSecretsScript(instance), { mode: 0o755 });
  return spawnSync('sh', [script], {
    encoding: 'utf8',
    env: { ...process.env, NEWGATE_SECRETS_SKIP_CHOWN: '1' },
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
    expect(password(worker.NEWGATE_RELAY_DATABASE_URL_DRIVE)).toBe(
      admin.NEWGATE_PG_RELAY_PASSWORD_DRIVE,
    );
    expect(core.NEWGATE_DATABASE_URL_TENANCY).toBe(admin.NEWGATE_DATABASE_URL_TENANCY);
    expect(password(admin.NEWGATE_PG_SUPERUSER_URL)).toBe(postgres.POSTGRES_PASSWORD);
    expect(keycloak.KC_DB_PASSWORD).toBe(admin.NEWGATE_PG_KEYCLOAK_PASSWORD);
    expect(keycloak.NEWGATE_ADMIN_CLIENT_SECRET).toBe(admin.NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET);
    expect(core.NEWGATE_S3_SECRET_ACCESS_KEY).toBe(worker.NEWGATE_S3_SECRET_ACCESS_KEY);
    const s3 = readFileSync(join(dir, 'newgate-seaweedfs-s3.json'), 'utf8');
    expect(s3).toContain(core.NEWGATE_S3_SECRET_ACCESS_KEY);
    expect(core.NEWGATE_S3_SECRET_ACCESS_KEY).toMatch(/^[A-Za-z0-9]{43,}$/);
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

  it('never overwrites existing secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    const before = readFileSync(join(dir, 'newgate-core.env'), 'utf8');
    const again = run(dir);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('existe déjà');
    expect(readFileSync(join(dir, 'newgate-core.env'), 'utf8')).toBe(before);
  });
});
