// admin mail-addresses de bout en bout : vraie base (identity, mail), faux Keycloak en HTTP.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createIdentityModule, IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import {
  modulePassword,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

const tenantId = parseTenantId(newId());
let mdb: ModuleTestDatabase;
let keycloak: Server;
let env: Record<string, string>;
let aliceId = '';

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
      { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
    ],
  });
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
    NEWGATE_DATABASE_URL_IDENTITY: mdb.env.db.urlFor('ng_identity', modulePassword('identity')),
    NEWGATE_DATABASE_URL_MAIL: mdb.env.db.urlFor('ng_mail', modulePassword('mail')),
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
    expect(err.map((line) => line.split(' ')[0])).toEqual(['bob', 'inconnu']);
  });
});
