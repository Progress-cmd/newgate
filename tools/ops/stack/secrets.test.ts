// secrets.sh, rendu dans la stack : génère sur le serveur un fichier de secrets par service (mode
// 600), sans jamais les afficher ni les écraser. Les secrets ne quittent pas le serveur.
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalJWKSet, importJWK, jwtVerify, SignJWT } from 'jose';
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

  it('never overwrites existing secrets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-secrets-'));
    expect(run(dir).status).toBe(0);
    const before = readFileSync(join(dir, 'newgate-core.env'), 'utf8');
    const again = run(dir);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain('existe déjà');
    expect(readFileSync(join(dir, 'newgate-core.env'), 'utf8')).toBe(before);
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
