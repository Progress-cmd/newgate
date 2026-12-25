// admin mail-addresses de bout en bout : vraie base (identity, mail), faux Keycloak en HTTP.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createIdentityModule, IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
import { createTenancyModule, TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  modulePassword,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import { exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

let tenantId: TenantId;
let mdb: ModuleTestDatabase;
let keycloak: Server;
let env: Record<string, string>;
let aliceId = '';

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
      { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
    ],
  });
  const tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  const tenant = await tenancy.createTenant({
    kind: 'organization',
    name: 'Acme',
    planId: 'pro',
  });
  tenantId = parseTenantId(tenant.tenantId);
  const identity = createIdentityModule({
    db: mdb.open('identity'),
    tenancy: { getEntitlements: () => Promise.resolve({ maxMembers: 10 } as never) },
  });
  for (const name of ['alice', 'bob']) {
    const user = await identity.createUser(tenantId, {
      keycloakSub: `kc-${name}`,
      email: `${name}@acme.test`,
      displayName: name,
    });
    if (name === 'alice') aliceId = user.userId;
  }
  // Seule Alice a ouvert son agenda : son compte Stalwart existe.
  await mdb.env.superuser.query(
    `insert into mail.accounts (tenant_id, user_id, account_name, stalwart_account_id)
     values ($1, $2, $3, 'b')`,
    [tenantId, aliceId, `${aliceId}@dav.example.org`],
  );

  keycloak = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    const url = new URL(req.url ?? '/', 'http://kc');
    if (url.pathname.endsWith('/token')) return res.end('{"access_token":"t","expires_in":60}');
    const username = url.searchParams.get('username') ?? '';
    res.end(
      JSON.stringify(
        ['alice', 'bob'].includes(username)
          ? [{ id: `kc-${username}`, username, attributes: { newgate_tenant_id: [tenantId] } }]
          : [],
      ),
    );
  });
  await new Promise<void>((resolve) => keycloak.listen(0, '127.0.0.1', resolve));
  env = {
    NEWGATE_DATABASE_URL_TENANCY: mdb.env.db.urlFor('ng_tenancy', modulePassword('tenancy')),
    NEWGATE_DATABASE_URL_IDENTITY: mdb.env.db.urlFor('ng_identity', modulePassword('identity')),
    NEWGATE_DATABASE_URL_MAIL: mdb.env.db.urlFor('ng_mail', modulePassword('mail')),
    NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
    NEWGATE_KEYCLOAK_URL: `http://127.0.0.1:${String((keycloak.address() as AddressInfo).port)}`,
    NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: 'dev-admin-client-secret',
  };
});

afterAll(async () => {
  keycloak.close();
  await mdb.close();
});

describe('admin mail-addresses', () => {
  it('writes the aliases of the known accounts and names the users without one, code 0', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAdmin(['mail-addresses'], env, {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      stdin: () =>
        Promise.resolve(
          JSON.stringify({
            technicalDomain: 'dav.example.org',
            domains: ['example.org'],
            addresses: {
              alice: ['alice@example.org'],
              bob: ['bob@example.org'],
              inconnu: ['inconnu@example.org'],
            },
          }),
        ),
    });
    expect(code, err.join('\n')).toBe(0);
    expect(out.join('\n')).toContain(aliceId);
    expect(out.join('\n')).toContain('"name":"alice"');
    expect(out.join('\n')).not.toMatch(/bob|inconnu/);
    // Plafonds de l'offre du tenant (D-78).
    expect(out.join('\n')).toContain('"rate":{"count":1000,');
    expect(err.map((line) => line.split(' ')[0])).toEqual(['bob', 'inconnu']);
  });

  it('adds the addresses created in the app, not the retired ones (D-105)', async () => {
    for (const [name, state] of [
      ['boutique@example.org', 'active'],
      ['en-cours@example.org', 'pending'],
      ['ancienne@example.org', 'retired'],
    ]) {
      await mdb.env.superuser.query(
        'insert into mail.addresses (tenant_id, id, user_id, address, state) values ($1, $2, $3, $4, $5)',
        [tenantId, newId(), aliceId, name, state],
      );
    }
    const run = async (addresses: Record<string, string[]>) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runAdmin(['mail-addresses'], env, {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        stdin: () =>
          Promise.resolve(
            JSON.stringify({
              technicalDomain: 'dav.example.org',
              domains: ['example.org'],
              addresses,
            }),
          ),
      });
      return { code, out: out.join('\n'), err: err.join('\n') };
    };
    // Sans aucune adresse dans instance.yaml pour elle, Alice garde les siennes.
    const kept = await run({});
    expect(kept.code, kept.err).toBe(0);
    expect(kept.out).toContain('"name":"boutique"');
    expect(kept.out).not.toMatch(/ancienne|en-cours/);
    // L'adresse qu'instance.yaml donnait à Alice (essai précédent) lui reste réservée.
    const { rows } = await mdb.env.superuser.query(
      'select user_id, state from mail.addresses where address = $1',
      ['alice@example.org'],
    );
    expect(rows).toEqual([{ user_id: aliceId, state: 'retired' }]);
    // Donnée à quelqu'un d'autre dans instance.yaml : arrêt, rien n'est écrit.
    const clash = await run({ bob: ['boutique@example.org'] });
    expect(clash.code).toBe(1);
    expect(clash.out).toBe('');
    expect(clash.err).toContain('boutique@example.org');
  });
});

describe('admin mail-suspend, mail-resume (D-78)', () => {
  it('changes the status of an account of the tenant, and names one it does not know', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const coreEnv = {
      NEWGATE_DATABASE_URL_MAIL: env.NEWGATE_DATABASE_URL_MAIL,
      NEWGATE_STALWART_JMAP_URL: 'http://127.0.0.1:1',
      NEWGATE_STALWART_ISSUER: 'http://127.0.0.1:1',
      NEWGATE_STALWART_TOKEN_KEY: JSON.stringify({ ...(await exportJWK(privateKey)), kid: 'k' }),
      NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.example.org',
      NEWGATE_DAV_URL: 'https://dav.example.org',
    };
    // Compte encore absent de Stalwart : l'état suffit, aucun appel.
    const userId = newId();
    await mdb.env.superuser.query(
      'insert into mail.accounts (tenant_id, user_id, account_name) values ($1, $2, $3)',
      [tenantId, userId, `${userId}@dav.example.org`],
    );
    const status = async () =>
      (
        await mdb.env.superuser.query<{ status: string }>(
          'select status from mail.accounts where user_id = $1',
          [userId],
        )
      ).rows[0]?.status;
    const err: string[] = [];
    const run = (name: string, tenant: string) =>
      runAdmin([name, '--tenant', tenant, '--user', userId], coreEnv, {
        out: () => undefined,
        err: (line) => err.push(line),
      });
    expect(await run('mail-suspend', tenantId), err.join('\n')).toBe(0);
    expect(await status()).toBe('disabled');
    expect(await run('mail-resume', newId())).toBe(1);
    expect(err.join('\n')).toContain('compte inconnu');
    expect(await status()).toBe('disabled');
    expect(await run('mail-resume', tenantId)).toBe(0);
    expect(await status()).toBe('active');
    // Pour account.sh sync : plusieurs comptes d'un coup ; un inconnu n'arrête pas les suivants.
    const many = await runAdmin(['mail-suspend', '--stdin'], coreEnv, {
      out: () => undefined,
      err: (line) => err.push(line),
      stdin: () => Promise.resolve(`${tenantId} ${newId()}\n${tenantId} ${userId}\n`),
    });
    expect(many, err.join('\n')).toBe(0);
    expect(await status()).toBe('disabled');
    expect(
      await runAdmin(['mail-suspend', '--stdin'], coreEnv, {
        out: () => undefined,
        err: () => undefined,
        stdin: () => Promise.resolve('pas des identifiants\n'),
      }),
    ).toBe(1);
    // Pour account.sh : une personne sans compte mail n'est pas une erreur, et rien n'est créé.
    const none = newId();
    const ifExists = ['--tenant', tenantId, '--user', none, '--if-exists'];
    const io = { out: () => undefined, err: (line: string) => err.push(line) };
    expect(await runAdmin(['mail-suspend', ...ifExists], coreEnv, io), err.join('\n')).toBe(0);
    expect(await runAdmin(['mail-resume', ...ifExists], coreEnv, io)).toBe(0);
    const { rowCount } = await mdb.env.superuser.query(
      'select 1 from mail.accounts where user_id = $1',
      [none],
    );
    expect(rowCount).toBe(0);
  });
});
