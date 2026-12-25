// admin account-disable et account-enable (D-119) : vraie base identity, faux Keycloak en HTTP.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createIdentityModule,
  IDENTITY_MIGRATIONS_DIR,
  type IdentityApi,
} from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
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
      { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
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
        const first = Number(url.searchParams.get('first') ?? '0');
        const max = Math.min(Number(url.searchParams.get('max') ?? '100'), 100);
        const found = kcUsers.filter((u) => username === null || u.username === username);
        return res.end(JSON.stringify(found.slice(first, first + max)));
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

describe('admin account-sync (D-119)', () => {
  // Chaque essai part d'une base sans autre compte : le rattrapage les lit tous.
  beforeEach(async () => {
    await mdb.env.superuser.query('delete from mail.accounts');
    await mdb.env.superuser.query('delete from identity.users');
  });

  const mailAccount = (userId: string, state: { status?: string; pending?: boolean } = {}) =>
    mdb.env.superuser.query(
      `insert into mail.accounts (tenant_id, user_id, account_name, stalwart_account_id, status, cut_pending)
       values ($1, $2, $3, 'b', $4, $5)`,
      [
        tenantId,
        userId,
        `${userId}@dav.example.org`,
        state.status ?? 'active',
        state.pending ?? false,
      ],
    );
  const kcUser = (username: string) => {
    const user = kcUsers.find((u) => u.username === username);
    if (user === undefined) throw new Error(username);
    return user;
  };
  const sync = () => run('account-sync');

  it('marks a person disabled in Keycloak only, and names the mail left to cut', async () => {
    const alice = await person('alice');
    const bob = await person('bob');
    for (const id of [alice, bob]) await mailAccount(id);
    kcUser('alice').enabled = false;
    const done = await sync();
    expect(done.code, done.err).toBe(0);
    expect(done.out).toEqual([`${tenantId} ${alice}`]);
    // Le journal du serveur dit qui a été coupé, sans nom ni adresse.
    expect(done.err).toContain(alice);
    expect(done.err).not.toContain('acme.test');
    expect(await status(alice)).toBe('disabled');
    expect(await status(bob)).toBe('active');
    expect(kcWrites).toEqual([]);
  });

  it('cuts a person deleted from Keycloak, beyond the first page of users', async () => {
    const gone = await person('gone');
    kcUsers = Array.from({ length: 130 }, (_, i) => ({
      id: `kc-${String(i)}`,
      username: `u${String(i)}`,
      enabled: true,
    }));
    const last = await person('last');
    expect((await sync()).code).toBe(0);
    expect(await status(gone)).toBe('disabled');
    expect(await status(last)).toBe('active');
  });

  it('never enables anybody', async () => {
    const carol = await person('carol');
    await identity.setUserStatus(tenantId, carol, 'disabled');
    expect(await sync()).toMatchObject({ code: 0, out: [] });
    expect(await status(carol)).toBe('disabled');
  });

  it('names a cut that did not finish, until it is done', async () => {
    const dave = await person('dave');
    const erin = await person('erin');
    await person('witness');
    await identity.setUserStatus(tenantId, dave, 'disabled');
    await mailAccount(dave, { status: 'disabled', pending: true });
    // Coupée jusqu'au bout : plus rien à faire à chaque passage.
    await identity.setUserStatus(tenantId, erin, 'disabled');
    await mailAccount(erin, { status: 'disabled' });
    expect((await sync()).out).toEqual([`${tenantId} ${dave}`]);
  });

  it('leaves an open account alone, even marked as half cut by an older version', async () => {
    const alice = await person('alice');
    await mailAccount(alice, { status: 'active', pending: true });
    expect(await sync()).toMatchObject({ code: 0, out: [], err: '' });
  });

  it('goes on after an account that cannot be compared, and names it', async () => {
    const ids = [];
    for (const name of ['anna', 'zoe', 'yann']) ids.push(await person(name));
    await person('witness');
    for (const name of ['anna', 'zoe', 'yann']) kcUser(name).enabled = false;
    kcFail = 'GET /users/kc-zoe';
    const done = await sync();
    expect(done.code).toBe(1);
    expect(done.err).toContain(`${String(ids[1])} : `);
    expect(await status(String(ids[0]))).toBe('disabled');
    expect(await status(String(ids[1]))).toBe('active');
    expect(await status(String(ids[2]))).toBe('disabled');
  });

  it('cuts nobody when Keycloak does not answer, but still names the cuts to finish', async () => {
    const alice = await person('alice');
    const dave = await person('dave');
    await mailAccount(alice);
    await mailAccount(dave, { status: 'disabled', pending: true });
    kcUser('alice').enabled = false;
    kcFail = 'GET /users';
    const done = await sync();
    expect(done).toMatchObject({ code: 1, out: [`${tenantId} ${dave}`] });
    expect(done.err).toContain('Keycloak');
    expect(await status(alice)).toBe('active');
  });

  it('cuts nobody when Keycloak knows none of the accounts (empty or another realm)', async () => {
    const alice = await person('alice');
    for (const others of [[], [{ id: 'kc-new', username: 'new', enabled: true }]]) {
      kcUsers = others;
      const done = await sync();
      expect(done).toMatchObject({ code: 1, out: [] });
      expect(done.err).toContain('aucun');
      expect(await status(alice)).toBe('active');
    }
  });

  it('has nothing to do on an instance without accounts', async () => {
    expect(await sync()).toMatchObject({ code: 0, out: [], err: '' });
  });
});
