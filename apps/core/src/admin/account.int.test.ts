// admin account-disable et account-enable (D-119) : vraie base identity, faux Keycloak en HTTP.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createIdentityModule,
  IDENTITY_MIGRATIONS_DIR,
  type IdentityApi,
} from '@newgate/module-identity';
import { createTenancyModule, TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId, type TenantId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  modulePassword,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

interface KcUser {
  id: string;
  username: string;
  enabled: boolean;
  email?: string;
  attributes?: Record<string, string[]>;
}

let mdb: ModuleTestDatabase;
let identity: IdentityApi;
let tenancy: ReturnType<typeof createTenancyModule>;
let keycloak: Server;
let env: Record<string, string>;
let tenantId: TenantId;
let otherTenant: TenantId;
/** Comptes du faux Keycloak, ses écritures, et le motif d'appel qui échoue. */
let kcUsers: KcUser[] = [];
let kcWrites: string[] = [];
let kcFail = '';

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
    ],
  });
  tenancy = createTenancyModule({ db: mdb.open('tenancy') });
  identity = createIdentityModule({ db: mdb.open('identity'), tenancy });
  const create = async (name: string) =>
    parseTenantId(
      (await tenancy.createTenant({ kind: 'organization', name, planId: 'pro' })).tenantId,
    );
  tenantId = await create('acme');
  otherTenant = await create('globex');

  keycloak = createServer((req, res) => {
    void (async () => {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      const url = new URL(req.url ?? '/', 'http://kc');
      const path = url.pathname.replace('/admin/realms/newgate', '');
      const call = `${req.method ?? ''} ${path}`;
      res.setHeader('content-type', 'application/json');
      if (path.endsWith('/token')) return res.end('{"access_token":"t","expires_in":60}');
      if (kcFail !== '' && call.includes(kcFail)) {
        res.statusCode = 503;
        return res.end('{}');
      }
      if (path === '/users') {
        const username = url.searchParams.get('username');
        return res.end(JSON.stringify(kcUsers.filter((u) => u.username === username)));
      }
      const user = kcUsers.find((u) => path.startsWith(`/users/${u.id}`));
      if (user === undefined) {
        res.statusCode = 404;
        return res.end('{}');
      }
      if (req.method === 'GET') return res.end(JSON.stringify(user));
      kcWrites.push(call);
      if (req.method === 'PUT') Object.assign(user, JSON.parse(body));
      res.statusCode = 204;
      return res.end();
    })();
  });
  await new Promise<void>((resolve) => keycloak.listen(0, '127.0.0.1', resolve));
  env = {
    NEWGATE_DATABASE_URL_IDENTITY: mdb.env.db.urlFor('ng_identity', modulePassword('identity')),
    NEWGATE_DATABASE_URL_TENANCY: mdb.env.db.urlFor('ng_tenancy', modulePassword('tenancy')),
    NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
    NEWGATE_KEYCLOAK_URL: `http://127.0.0.1:${String((keycloak.address() as AddressInfo).port)}`,
    NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: 'dev-client-secret-value',
  };
});

afterAll(async () => {
  await new Promise((resolve) => keycloak.close(resolve));
  await mdb.close();
});

beforeEach(() => {
  kcUsers = [];
  kcWrites = [];
  kcFail = '';
});

/** Une personne dans Keycloak et dans NewGate ; rend son identifiant NewGate. */
async function person(username: string, tenant = tenantId): Promise<string> {
  const id = `kc-${username}`;
  kcUsers.push({
    id,
    username,
    enabled: true,
    email: `${username}@acme.test`,
    attributes: { newgate_tenant_id: [tenant] },
  });
  const user = await identity.createUser(tenant, {
    keycloakSub: id,
    email: `${username}@acme.test`,
    displayName: username,
  });
  return user.userId;
}

async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAdmin(args, env, {
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err: err.join('\n') };
}

const enabled = (username: string) => kcUsers.find((u) => u.username === username)?.enabled;
const status = async (userId: string, tenant = tenantId) =>
  (await identity.getUser(tenant, userId))?.status;

describe('admin account-disable, account-enable (D-119)', () => {
  it('disables in Keycloak, closes the sessions, marks the account, and names it for the mail', async () => {
    const alice = await person('alice');
    const bob = await person('bob');
    const done = await run('account-disable', '--user', 'alice');
    expect(done.code, done.err).toBe(0);
    // Sortie lue par account.sh : le tenant et l'utilisateur, rien d'autre.
    expect(done.out).toEqual([`${tenantId} ${alice}`]);
    expect(enabled('alice')).toBe(false);
    expect(kcUsers[0]?.email).toBe('alice@acme.test');
    expect(kcWrites).toEqual(['PUT /users/kc-alice', 'POST /users/kc-alice/logout']);
    expect(await status(alice)).toBe('disabled');
    expect(enabled('bob')).toBe(true);
    expect(await status(bob)).toBe('active');
    // Relancer : même résultat.
    expect(await run('account-disable', '--user', 'alice')).toMatchObject({
      code: 0,
      out: [`${tenantId} ${alice}`],
    });
  });

  it('enables again, and takes the name whatever its case', async () => {
    const carol = await person('carol');
    await run('account-disable', '--user', 'carol');
    kcWrites = [];
    expect(await run('account-enable', '--user', 'Carol')).toMatchObject({
      code: 0,
      out: [`${tenantId} ${carol}`],
    });
    expect(enabled('carol')).toBe(true);
    expect(await status(carol)).toBe('active');
    expect(kcWrites).toEqual(['PUT /users/kc-carol']);
  });

  it('still marks the account when Keycloak refuses, and says what is left to do', async () => {
    const dave = await person('dave');
    kcFail = 'PUT /users';
    const done = await run('account-disable', '--user', 'dave');
    expect(done.code).toBe(1);
    expect(done.err).toContain('Keycloak');
    expect(done.err).toContain('relancer');
    // Le mail doit quand même être coupé : account.sh lit cette ligne.
    expect(done.out).toEqual([`${tenantId} ${dave}`]);
    expect(await status(dave)).toBe('disabled');
  });

  it('disables a person who never opened NewGate, without an account to name', async () => {
    kcUsers.push({ id: 'kc-erin', username: 'erin', enabled: true });
    const done = await run('account-disable', '--user', 'erin');
    expect(done).toMatchObject({ code: 0, out: [] });
    expect(done.err).toContain('aucun compte NewGate');
    expect(enabled('erin')).toBe(false);
  });

  it('closes the door to a first request with a token still valid (D-35)', async () => {
    kcUsers.push({
      id: 'kc-ivan',
      username: 'ivan',
      enabled: true,
      email: 'ivan@acme.test',
      attributes: { newgate_tenant_id: [tenantId] },
    });
    const done = await run('account-disable', '--user', 'ivan');
    expect(done.code, done.err).toBe(0);
    // Ce que ferait sa première requête, dans les minutes de validité de son jeton.
    const user = await identity.ensureUser(tenantId, {
      keycloakSub: 'kc-ivan',
      email: 'ivan@acme.test',
      displayName: 'Ivan',
    });
    expect(user.status).toBe('disabled');
    expect(done.out).toEqual([`${tenantId} ${user.userId}`]);
  });

  it('finds the account whatever the tenant written in Keycloak', async () => {
    const heidi = await person('heidi');
    const judy = await person('judy');
    for (const user of kcUsers) {
      if (user.username === 'heidi') user.attributes = { newgate_tenant_id: [otherTenant] };
      if (user.username === 'judy') delete user.attributes;
    }
    expect((await run('account-disable', '--user', 'heidi')).out).toEqual([`${tenantId} ${heidi}`]);
    expect((await run('account-disable', '--user', 'judy')).out).toEqual([`${tenantId} ${judy}`]);
    expect(await status(heidi)).toBe('disabled');
    expect(await status(judy)).toBe('disabled');
  });

  it('cuts Keycloak even when the database does not answer, and does not call it done', async () => {
    kcUsers.push({ id: 'kc-karl', username: 'karl', enabled: true });
    const good = env.NEWGATE_PG_BACKUP_URL ?? '';
    env.NEWGATE_PG_BACKUP_URL = 'postgres://newgate_backup:dev-wrong@127.0.0.1:1/newgate';
    try {
      const done = await run('account-disable', '--user', 'karl');
      expect(done).toMatchObject({ code: 1, out: [] });
      expect(done.err).toContain('compte non désactivé dans NewGate');
    } finally {
      env.NEWGATE_PG_BACKUP_URL = good;
    }
    expect(enabled('karl')).toBe(false);
  });

  it('closes NewGate again when Keycloak refuses to enable', async () => {
    const lena = await person('lena');
    await run('account-disable', '--user', 'lena');
    kcFail = 'PUT /users';
    expect(await run('account-enable', '--user', 'lena')).toMatchObject({ code: 1, out: [] });
    expect(await status(lena)).toBe('disabled');
  });

  it('leaves an account closed when the tenant is full', async () => {
    const tenant = parseTenantId(
      (await tenancy.createTenant({ kind: 'personal', name: 'solo', planId: 'free' })).tenantId,
    );
    const frank = await person('frank', tenant);
    await run('account-disable', '--user', 'frank');
    await identity.createUser(tenant, {
      keycloakSub: newId(),
      email: 'g@acme.test',
      displayName: 'g',
    });
    const done = await run('account-enable', '--user', 'frank');
    expect(done).toMatchObject({ code: 1, out: [] });
    expect(done.err).toContain('membres');
    expect(enabled('frank')).toBe(false);
    expect(await status(frank, tenant)).toBe('disabled');
  });

  it('refuses an unknown name and a service account', async () => {
    expect((await run('account-disable', '--user', 'nobody')).err).toContain('inconnu');
    kcUsers.push({ id: 'kc-sa', username: 'service-account-newgate-admin', enabled: true });
    expect((await run('account-disable', '--user', 'service-account-newgate-admin')).code).toBe(1);
    expect(kcWrites.some((w) => w.includes('kc-sa'))).toBe(false);
    expect((await run('account-disable')).err).toContain('--user');
  });
});
