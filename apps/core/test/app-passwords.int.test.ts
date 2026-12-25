// Mots de passe d'application (D-62, D-68 ; T10, T11, T14 de docs/securite/agenda-contacts.md) et
// adresses créées par l'utilisateur (D-105, docs/securite/mail.md) :
// routes de core de bout en bout, contre un vrai Stalwart qui fait confiance à la clé de core.
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { MAIL_MIGRATIONS_DIR } from '@newgate/module-mail';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { createLogger, newId, parseTenantId } from '@newgate/platform';
import { createTokenVerifier } from '@newgate/platform/http';
import {
  BACKUP_PASSWORD,
  modulePassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '@newgate/platform/testing';
import {
  createTestIssuer,
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from '../src/admin/cli.ts';
import { buildCoreApp } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const DAV_URL = 'https://dav.example.test';
const logLines: string[] = [];
const logger = createLogger({
  name: 'core',
  destination: { write: (line: string) => void logLines.push(line) },
});

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let apiKey: KeyPair['privateKey'];
let mdb: ModuleTestDatabase;
let stalwart: StalwartTestServer;
let stalwartIssuer: TestIssuer;
let modules: CoreModules;
let app: FastifyInstance;

interface Who {
  sub: string;
  tenant: string;
  email: string;
}
const alice: Who = { sub: newId(), tenant: '', email: 'alice@acme.test' };
const bob: Who = { sub: newId(), tenant: '', email: 'bob@globex.test' };
const dora: Who = { sub: newId(), tenant: '', email: 'dora@acme.test' };

let mailEnv: Record<string, string>;

beforeAll(async () => {
  const api = await generateKeyPair('RS256', { extractable: true });
  apiKey = api.privateKey;
  const verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: 'newgate-api',
    keys: createLocalJWKSet({
      keys: [{ ...(await exportJWK(api.publicKey)), kid: 'k1', alg: 'RS256' }],
    }),
  });
  const derived = await generateKeyPair('ES256', { extractable: true });
  const derivedJwk = { ...(await exportJWK(derived.privateKey)), kid: 'core-test' };
  stalwartIssuer = await createTestIssuer({
    privateKey: derivedJwk,
    publicUrl: MAIL_TEST_ISSUER_URL,
  });
  [mdb, stalwart] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
        { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
        { module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR },
      ],
    }),
    startStalwartTestServer({
      issuer: stalwartIssuer,
      mail: true,
      mailDomains: ['un.test'],
    }),
  ]);
  // Comme en production : `core` est exempté des limites par adresse (fait 13).
  await stalwart.applyPlan(
    ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']
      .map((address) =>
        JSON.stringify({
          '@type': 'upsert',
          object: 'AllowedIp',
          matchOn: ['address'],
          value: { docker: { address, reason: 'essais' } },
        }),
      )
      .join('\n'),
  );
  // Le tenant d'Alice existe avant la composition : `openTo` le nomme (D-105).
  const { tenancy } = composeModules(['tenancy'], (m) => mdb.open(m));
  if (tenancy === undefined) throw new Error('tenancy absent');
  const A = (await tenancy.createTenant({ kind: 'organization', name: 'Acme', planId: 'business' }))
    .tenantId;
  const B = (await tenancy.createTenant({ kind: 'organization', name: 'Globex', planId: 'pro' }))
    .tenantId;
  modules = composeModules(['tenancy', 'identity', 'mail'], (m) => mdb.open(m), undefined, {
    jmapUrl: stalwart.baseUrl,
    issuerUrl: stalwartIssuer.url,
    privateKey: derivedJwk,
    accountDomain: stalwart.technicalDomain,
    davUrl: DAV_URL,
    mailDomains: ['un.test'],
    addressesOpenTo: [A],
    managedAddresses: ['direction@un.test'],
  });
  mailEnv = {
    NEWGATE_STALWART_JMAP_URL: stalwart.baseUrl,
    NEWGATE_STALWART_ISSUER: stalwartIssuer.url,
    NEWGATE_STALWART_TOKEN_KEY: JSON.stringify(derivedJwk),
    NEWGATE_STALWART_ACCOUNT_DOMAIN: stalwart.technicalDomain,
    NEWGATE_DAV_URL: DAV_URL,
  };
  alice.tenant = A;
  dora.tenant = A;
  bob.tenant = B;
  app = await buildCoreApp({ modules, verifier, logger });
}, 300_000);

afterAll(async () => {
  await app.close();
  await Promise.all([mdb.close(), stalwart.stop()]);
  await stalwartIssuer.stop();
});

/** Jeton d'accès ; `authAge` : secondes depuis la connexion (`auth_time`), `null` pour l'omettre. */
async function token(who: Who, authAge: number | null = 60): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    typ: 'Bearer',
    tenant_id: who.tenant,
    email: who.email,
    ...(authAge === null ? {} : { auth_time: now - authAge }),
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(who.sub)
    .setIssuer(ISSUER)
    .setAudience('newgate-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(apiKey);
}

async function call(
  who: Who | null,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  opts: { json?: unknown; authAge?: number | null } = {},
) {
  const headers: Record<string, string> = {};
  if (who !== null) headers.authorization = `Bearer ${await token(who, opts.authAge)}`;
  const res = await app.inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(opts.json === undefined ? {} : { payload: opts.json as object }),
  });
  const json = res.headers['content-type']?.toString().includes('json')
    ? (JSON.parse(res.body) as Record<string, unknown>)
    : {};
  return { res, json };
}

interface Created {
  id: string;
  secret: string;
  username: string;
  server: string;
}

async function create(who: Who, label = 'Téléphone'): Promise<Created> {
  const { res, json } = await call(who, 'POST', '/app-passwords', { json: { label } });
  if (res.statusCode !== 201) throw new Error(`${String(res.statusCode)} ${res.body}`);
  return json as unknown as Created;
}

const basic = (user: string, secret: string) =>
  `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;

async function davStatus(username: string, secret: string): Promise<number> {
  const response = await fetch(`${stalwart.baseUrl}/dav/cal/${encodeURIComponent(username)}/`, {
    method: 'PROPFIND',
    headers: {
      authorization: basic(username, secret),
      depth: '0',
      'content-type': 'application/xml',
    },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>',
  });
  await response.body?.cancel();
  return response.status;
}

describe('app passwords', () => {
  it('shows the secret once, never caches it, and never writes it to the logs', async () => {
    const { res, json } = await call(alice, 'POST', '/app-passwords', {
      json: { label: 'Téléphone' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    const created = json as unknown as Created;
    expect(created.secret).toMatch(/^app_[A-Za-z0-9]{36}$/);
    expect(created.server).toBe(DAV_URL);
    expect(created.username).toMatch(new RegExp(`@${stalwart.technicalDomain}$`));
    const list = await call(alice, 'GET', '/app-passwords');
    expect(list.res.statusCode).toBe(200);
    expect(list.json.items).toEqual(
      expect.arrayContaining([
        {
          id: created.id,
          label: 'Téléphone',
          profile: 'dav',
          createdAt: expect.any(String) as string,
        },
      ]),
    );
    expect(list.res.body).not.toContain(created.secret);
    expect(logLines.join('\n')).not.toContain(created.secret);
    expect(logLines.join('\n')).not.toContain('eyJ');
  });

  it('opens CalDAV with the secret, never JMAP, and closes it as soon as it is revoked', async () => {
    const created = await create(dora);
    expect(await davStatus(created.username, created.secret)).toBe(207);
    const jmap = await fetch(`${stalwart.baseUrl}/jmap/`, {
      method: 'POST',
      headers: {
        authorization: basic(created.username, created.secret),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
        methodCalls: [['Calendar/get', { ids: null }, 'c']],
      }),
    });
    expect(jmap.status === 200 ? await jmap.text() : jmap.status).not.toMatch(/"list"/);
    const revoked = await call(dora, 'DELETE', `/app-passwords/${created.id}`);
    expect(revoked.res.statusCode).toBe(204);
    expect(await davStatus(created.username, created.secret)).toBe(401);
    const list = await call(dora, 'GET', '/app-passwords');
    expect(list.json.items).toEqual([]);
  });

  it('revokes all the passwords of the person who asks, and nobody else’s (D-119)', async () => {
    const ann: Who = { sub: newId(), tenant: bob.tenant, email: 'ann@globex.test' };
    const [phone, laptop] = [await create(ann, 'Téléphone'), await create(ann, 'Portable')];
    const other = await create(bob, 'Téléphone');
    expect((await call(ann, 'DELETE', '/app-passwords')).res.statusCode).toBe(204);
    for (const { username, secret } of [phone, laptop]) {
      expect(await davStatus(username, secret)).toBe(401);
    }
    expect(await davStatus(other.username, other.secret)).toBe(207);
    await call(bob, 'DELETE', `/app-passwords/${other.id}`);
  });

  it('requires a sign-in of less than 10 minutes to create one (T11)', async () => {
    for (const authAge of [11 * 60, null]) {
      const { res, json } = await call(alice, 'POST', '/app-passwords', {
        json: { label: 'Vieux' },
        authAge,
      });
      expect(res.statusCode).toBe(401);
      expect(json.type).toBe('/problems/reauthentication-required');
    }
  });

  it('bounds the label', async () => {
    for (const label of ['', 'x'.repeat(65), 'a\u0000b']) {
      const { res } = await call(alice, 'POST', '/app-passwords', { json: { label } });
      expect(res.statusCode, JSON.stringify(label)).toBe(400);
    }
  });

  it('answers 404 to bob for an id of alice, and leaves it working', async () => {
    const created = await create(alice, 'Thunderbird');
    const { res, json } = await call(bob, 'DELETE', `/app-passwords/${created.id}`);
    expect(res.statusCode).toBe(404);
    expect(json.type).toBe('/problems/not-found');
    expect(await davStatus(created.username, created.secret)).toBe(207);
  });

  it('gives the DAV settings of the caller', async () => {
    const { res, json } = await call(bob, 'GET', '/app-passwords/dav-settings');
    expect(res.statusCode).toBe(200);
    expect(json).toEqual({
      server: DAV_URL,
      username: expect.stringMatching(new RegExp(`@${stalwart.technicalDomain}$`)) as string,
    });
  });

  it('offers the mail profile only to a user with a readable address (D-75)', async () => {
    const settings = await call(bob, 'GET', '/app-passwords/mail-settings');
    expect(settings.res.statusCode).toBe(200);
    expect(settings.json).toEqual({ settings: null });
    const refused = await call(bob, 'POST', '/app-passwords', {
      json: { label: 'Courrier', profile: 'mail' },
    });
    expect(refused.res.statusCode).toBe(409);
    expect(refused.json.type).toBe('/problems/mail-not-available');
    const unknown = await call(bob, 'POST', '/app-passwords', {
      json: { label: 'Courrier', profile: 'jmap' },
    });
    expect(unknown.res.statusCode).toBe(400);
  });

  it('writes neither the readable address, the label nor the secret of a mail password to the logs', async () => {
    const zoe: Who = { sub: newId(), tenant: alice.tenant, email: 'zoe@acme.test' };
    // Première visite : le compte Stalwart est créé, l'adresse lisible vient ensuite par le plan.
    const { username } = (await call(zoe, 'GET', '/app-passwords/dav-settings')).json;
    await stalwart.applyPlan(
      [
        {
          '@type': 'upsert',
          object: 'Domain',
          matchOn: ['name'],
          value: { dom: { name: 'un.test' } },
        },
        {
          '@type': 'upsert',
          object: 'Account',
          matchOn: ['name'],
          value: {
            zoe: {
              '@type': 'User',
              name: String(username).split('@')[0],
              aliases: { 0: { name: 'zoe.marqueur', domainId: '#dom', enable: true } },
            },
          },
        },
      ]
        .map((op) => JSON.stringify(op))
        .join('\n'),
    );
    const before = logLines.length;
    const settings = await call(zoe, 'GET', '/app-passwords/mail-settings');
    expect(settings.json).toMatchObject({ settings: { username: 'zoe.marqueur@un.test' } });
    const created = await call(zoe, 'POST', '/app-passwords', {
      json: { label: 'libellé-marqueur', profile: 'mail' },
    });
    expect(created.res.statusCode).toBe(201);
    await call(zoe, 'GET', '/app-passwords');
    await call(zoe, 'DELETE', `/app-passwords/${String(created.json.id)}`);
    const logs = logLines.slice(before).join('\n');
    expect(logs).not.toBe('');
    expect(logs).not.toMatch(/marqueur/);
    expect(logs).not.toContain(String(created.json.secret));
  });

  it('refuses every route without a token (T10)', async () => {
    for (const [method, url] of [
      ['GET', '/app-passwords'],
      ['POST', '/app-passwords'],
      ['DELETE', '/app-passwords'],
      ['DELETE', '/app-passwords/b'],
      ['GET', '/app-passwords/dav-settings'],
      ['GET', '/app-passwords/mail-settings'],
    ] as const) {
      expect((await call(null, method, url)).res.statusCode).toBe(401);
    }
  });

  it('allows 10 creations per hour and per user, then 429 (D-62)', async () => {
    const eve: Who = { sub: newId(), tenant: bob.tenant, email: 'eve@globex.test' };
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) ids.push((await create(eve, `n${String(i)}`)).id);
    const eleventh = await call(eve, 'POST', '/app-passwords', { json: { label: 'n10' } });
    expect(eleventh.res.statusCode).toBe(429);
    expect(eleventh.json.type).toBe('/problems/rate-limited');
    for (const id of ids) await call(eve, 'DELETE', `/app-passwords/${id}`);
  });
});

describe('mail space (D-119)', () => {
  it('tells each person the space of their own mailbox, calendar included', async () => {
    expect((await call(null, 'GET', '/mail/space')).res.statusCode).toBe(401);
    const used = async (who: Who) => {
      const { res, json } = await call(who, 'GET', '/mail/space');
      expect(res.statusCode, res.body).toBe(200);
      expect(Object.keys(json)).toEqual(['usedBytes', 'limitBytes']);
      expect(json.limitBytes).toBe(who === bob ? 25_000_000_000 : 50_000_000_000);
      return json.usedBytes as number;
    };
    const { username, secret, id } = await create(alice, 'Place');
    const uid = newId();
    const put = await fetch(
      `${stalwart.baseUrl}/dav/cal/${encodeURIComponent(username)}/default/${uid}.ics`,
      {
        method: 'PUT',
        headers: { authorization: basic(username, secret), 'content-type': 'text/calendar' },
        body: [
          'BEGIN:VCALENDAR',
          'VERSION:2.0',
          'PRODID:-//newgate//test//',
          'BEGIN:VEVENT',
          `UID:${uid}`,
          'DTSTAMP:20261201T100000Z',
          'DTSTART:20261224T100000Z',
          'SUMMARY:Place',
          `DESCRIPTION:${'z'.repeat(20_000)}`,
          'END:VEVENT',
          'END:VCALENDAR',
          '',
        ].join('\r\n'),
      },
    );
    expect(put.status).toBe(201);
    expect(await used(alice)).toBeGreaterThan(20_000);
    expect(await used(bob)).toBeLessThan(20_000);
    await call(alice, 'DELETE', `/app-passwords/${id}`);
  });

  it('lists every mailbox for the administrator, page after page', async () => {
    const people = [alice, bob, dora];
    for (const who of people) await call(who, 'GET', '/mail/space');
    const out: string[] = [];
    const code = await runAdmin(['mail-space'], mailEnv, {
      out: (line) => out.push(line),
      err: (line) => out.push(line),
    });
    expect(code, out.join('\n')).toBe(0);
    const { rows } = await mdb.env.superuser.query<{ user_id: string }>(
      'select user_id from mail.accounts where stalwart_account_id is not null',
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const { user_id } of rows) expect(out.join('\n')).toContain(user_id);
  });
});

describe('mailbox limits (D-120)', () => {
  const admin = async (args: string[], env: Record<string, string>, input = '') => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runAdmin(args, env, {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
      stdin: () => Promise.resolve(input),
    });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('brings every account to the limit of its tenant, those opened before it included', async () => {
    await call(alice, 'GET', '/mail/space');
    await call(bob, 'GET', '/mail/space');
    const tenant = parseTenantId(bob.tenant);
    await modules.tenancy?.setEntitlementOverrides(tenant, { mailboxGb: 3 });
    const { rows } = await mdb.env.superuser.query<{ id: string; sub: string }>(
      'select user_id::text as id, keycloak_sub as sub from identity.users',
    );
    const idOf = ({ sub }: Who) => rows.find((row) => row.sub === sub)?.id ?? 'absent';
    const listed = await admin(['mailbox-limits'], {
      NEWGATE_DATABASE_URL_TENANCY: mdb.env.db.urlFor('ng_tenancy', modulePassword('tenancy')),
      NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
    });
    expect(listed.code, listed.err).toBe(0);
    expect(listed.out).toContain(`${idOf(bob)} 3000000000`);
    const applied = await admin(['mailbox-limits', '--stdin'], mailEnv, `${listed.out}\n`);
    expect(applied.code, applied.err).toBe(0);
    // Personne n'est nommé : la sortie du déploiement se garde.
    expect(applied.out).toMatch(/^[1-9] limites? de boîte mises? à jour$/);
    const missing = await admin(['mailbox-limits', '--stdin'], mailEnv, `${idOf(bob)} 1\n`);
    expect(missing.out).toMatch(/^1 limite de boîte mise à jour$/);
    // Rien n'est tu : une boîte pleine d'un coup, un compte que la base ne connaît pas.
    expect(missing.err).toMatch(/^1 boîte déjà au-dessus de sa limite/m);
    expect(missing.err).toMatch(/compte\(s\) de Stalwart absent\(s\) de la base/);
    expect(missing.err).not.toContain(idOf(bob));
    await admin(['mailbox-limits', '--stdin'], mailEnv, listed.out);
    const space = await admin(['mail-space'], mailEnv);
    expect(space.out).toMatch(new RegExp(`sur 3 Go  ${idOf(bob)}`));
    expect(space.out).toMatch(new RegExp(`sur 50 Go  ${idOf(alice)}`));
    const again = await admin(['mailbox-limits', '--stdin'], mailEnv, listed.out);
    expect(again.out).toBe('0 limite de boîte mise à jour');
    await modules.tenancy?.setEntitlementOverrides(tenant, {});
  });
});

describe('mail addresses (D-105)', () => {
  const add = (who: Who, address: string) =>
    call(who, 'POST', '/mail/addresses', { json: { address } });
  const list = async (who: Who) =>
    (await call(who, 'GET', '/mail/addresses')).json as {
      items: { id: string | null; address: string; state: string }[];
      domains: string[];
    };

  it('creates, lists and retires an address, which never reaches the logs', async () => {
    const { res, json } = await add(alice, 'Alice@un.test');
    expect(res.statusCode, res.body).toBe(201);
    expect(json).toMatchObject({ address: 'alice@un.test', state: 'active' });
    const second = await add(alice, 'boutique@un.test');
    expect(second.res.statusCode).toBe(201);
    expect(await list(alice)).toEqual({
      items: [json, second.json].map((item) => ({ ...item, redirect: null })),
      domains: ['un.test'],
    });
    const id = String(second.json.id);
    expect((await call(alice, 'DELETE', `/mail/addresses/${id}`)).res.statusCode).toBe(204);
    expect((await list(alice)).items).toContainEqual({
      id,
      address: 'boutique@un.test',
      state: 'retired',
      redirect: null,
    });
    expect(logLines.join('\n')).not.toMatch(/@un\.test/i);
  });

  it('says why an address is refused, the same way whoever holds it', async () => {
    const problems = async (who: Who, address: string) => {
      const { res, json } = await add(who, address);
      return [res.statusCode, json.type];
    };
    // Prise par une collègue, attribuée par instance.yaml, ou réservée au service : même réponse.
    for (const address of ['alice@un.test', 'direction@un.test', 'postmaster@un.test']) {
      expect(await problems(dora, address), address).toEqual([
        409,
        '/problems/address-unavailable',
      ]);
    }
    expect((await problems(dora, 'pas une adresse'))[0]).toBe(400);
    expect((await problems(dora, 'dora@ailleurs.test'))[0]).toBe(400);
  });

  it('keeps the last address of an account', async () => {
    const [only] = (await list(alice)).items;
    const { res, json } = await call(alice, 'DELETE', `/mail/addresses/${String(only?.id)}`);
    expect([res.statusCode, json.type]).toEqual([409, '/problems/last-address']);
  });

  it('is closed to a tenant that openTo does not name', async () => {
    const { res, json } = await add(bob, 'bob@un.test');
    expect([res.statusCode, json.type]).toEqual([403, '/problems/addresses-closed']);
    expect(await list(bob)).toEqual({ items: [], domains: [] });
  });

  it('hides the addresses of others, in the tenant and outside, and wants a token', async () => {
    const [only] = (await list(alice)).items;
    for (const who of [dora, bob]) {
      expect(JSON.stringify(await list(who))).not.toContain('alice');
      const { res } = await call(who, 'DELETE', `/mail/addresses/${String(only?.id)}`);
      expect(res.statusCode).toBe(404);
    }
    expect((await call(null, 'GET', '/mail/addresses')).res.statusCode).toBe(401);
    expect((await call(null, 'POST', '/mail/addresses', { json: {} })).res.statusCode).toBe(401);
    expect((await call(null, 'DELETE', `/mail/addresses/${newId()}`)).res.statusCode).toBe(401);
    expect((await list(alice)).items).toContainEqual(only);
  });

  it('stops at the entitlement of the plan, then at the hourly limit', async () => {
    const types: unknown[] = [];
    for (let n = 0; n < 21; n++) {
      const { res, json } = await add(dora, `dora${String(n)}@un.test`);
      types.push(res.statusCode === 201 ? 201 : json.type);
      if (res.statusCode === 429) break;
    }
    expect(types.filter((type) => type === 201)).toHaveLength(10);
    expect(types[10]).toBe('/problems/address-limit');
    expect(types.at(-1)).toBe('/problems/rate-limited');
  });
});

describe('redirects (D-105)', () => {
  const FROM = 'alice@un.test';
  const TO = 'dora0@un.test';
  const ask = (who: Who | null, json: object = {}, authAge?: number) =>
    call(who, 'PUT', '/mail/redirects', {
      json: { address: FROM, destination: TO, ...json },
      ...(authAge === undefined ? {} : { authAge }),
    });
  const confirm = (who: Who | null, id: string, code: string) =>
    call(who, 'POST', `/mail/redirects/${id}/confirm`, { json: { code } });
  const stop = (who: Who | null, id: string) => call(who, 'DELETE', `/mail/redirects/${id}`);
  const outcome = ({ res, json }: Awaited<ReturnType<typeof call>>) => [res.statusCode, json.type];
  let id = '';
  let code = '';

  /** Le code, lu dans la boîte de la destination. */
  async function readCode(): Promise<string> {
    const { rows } = await mdb.env.superuser.query<{ user_id: string }>(
      'SELECT user_id FROM mail.addresses WHERE address = $1',
      [TO],
    );
    const ctx = { tenantId: parseTenantId(dora.tenant), userId: rows[0]?.user_id ?? '' };
    let found: string | undefined;
    await expect
      .poll(
        async () => {
          const answer = await modules.mail?.jmap(
            ctx,
            'mail',
            ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
            [
              ['Email/query', {}, 'q'],
              [
                'Email/get',
                {
                  '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
                  properties: ['bodyValues'],
                  fetchTextBodyValues: true,
                },
                'g',
              ],
            ],
          );
          found = / : (\d{8})\b/.exec(JSON.stringify(answer?.methodResponses))?.[1];
          return found;
        },
        { timeout: 20_000, interval: 300 },
      )
      .toBeDefined();
    return found ?? '';
  }

  it('wants a token, and a recent sign-in to ask', async () => {
    expect((await ask(null)).res.statusCode).toBe(401);
    expect((await confirm(null, newId(), '12345678')).res.statusCode).toBe(401);
    expect((await stop(null, newId())).res.statusCode).toBe(401);
    expect(outcome(await ask(alice, {}, 3600))).toEqual([
      401,
      '/problems/reauthentication-required',
    ]);
  });

  it('refuses the address of another, a closed tenant and a destination that would loop', async () => {
    expect((await ask(alice, { address: TO, destination: 'x@un.test' })).res.statusCode).toBe(404);
    expect(outcome(await ask(bob))).toEqual([403, '/problems/addresses-closed']);
    expect(outcome(await ask(alice, { destination: FROM }))).toEqual([
      400,
      '/problems/redirect-destination',
    ]);
  });

  it('asks, and tells no one else: neither the code nor the redirect', async () => {
    const asked = await ask(alice);
    expect(asked.res.statusCode, asked.res.body).toBe(200);
    expect(asked.json).toEqual({
      id: asked.json.id,
      destination: TO,
      keepCopy: true,
      state: 'pending',
    });
    id = String(asked.json.id);
    code = await readCode();
    expect(asked.res.body).not.toContain(code);
    for (const who of [dora, bob]) {
      expect((await confirm(who, id, code)).res.statusCode).toBe(404);
      expect((await stop(who, id)).res.statusCode).toBe(404);
    }
  });

  it('refuses a wrong code, accepts the right one, then keeps the address in place', async () => {
    const wrong = code === '00000000' ? '00000001' : '00000000';
    expect(outcome(await confirm(alice, id, wrong))).toEqual([409, '/problems/redirect-code']);
    expect((await confirm(alice, id, '123')).res.statusCode).toBe(400);
    const active = await confirm(alice, id, code);
    expect(active.res.statusCode, active.res.body).toBe(200);
    expect(active.json).toMatchObject({ id, state: 'active' });

    // Une deuxième adresse : le refus vient de la redirection, pas de la dernière adresse.
    await call(alice, 'POST', '/mail/addresses', { json: { address: 'boutique@un.test' } });
    const { json } = await call(alice, 'GET', '/mail/addresses');
    const mine = (json.items as { id: string; address: string }[]).find((a) => a.address === FROM);
    expect(outcome(await call(alice, 'DELETE', `/mail/addresses/${String(mine?.id)}`))).toEqual([
      409,
      '/problems/address-redirected',
    ]);
    expect((await stop(alice, id)).res.statusCode).toBe(204);
    expect((await stop(alice, id)).res.statusCode).toBe(404);
  });

  it('limits the codes sent to one destination, then the requests of one person', async () => {
    const types: unknown[] = [];
    // Une seule demande déjà comptée : ni celle de bob (tenant fermé), ni les refus.
    for (let n = 0; n < 5; n++) {
      const { res, json } = await ask(alice);
      types.push(res.statusCode === 200 ? 200 : json.type);
    }
    expect(types).toEqual([200, 200, 200, 200, '/problems/rate-limited']);
    // Une autre destination reste ouverte, jusqu'à la limite de la personne.
    const others: number[] = [];
    for (let n = 0; n < 11; n++) {
      others.push(
        (await ask(alice, { destination: `dora${String(n + 1)}@un.test` })).res.statusCode,
      );
    }
    expect(others[0]).toBe(200);
    expect(others.at(-1)).toBe(429);
  });

  it('writes no address, destination or code to the logs', () => {
    const logs = logLines.join('\n');
    expect(logs).not.toMatch(/@un\.test/i);
    expect(logs).not.toContain(code);
  });
});

describe('absence (D-109)', () => {
  const PATH = '/mail/absence';
  const absence = {
    firstDay: '2020-01-01',
    lastDay: null,
    subject: 'Absente',
    text: 'Je reviens bientôt.',
    timeZone: 'Europe/Paris',
  };
  const set = (who: Who | null, json: object = {}) =>
    call(who, 'PUT', PATH, { json: { ...absence, ...json } });
  const read = async (who: Who) => (await call(who, 'GET', PATH)).json;

  it('wants a token', async () => {
    expect((await set(null)).res.statusCode).toBe(401);
    expect((await call(null, 'GET', PATH)).res.statusCode).toBe(401);
    expect((await call(null, 'DELETE', PATH)).res.statusCode).toBe(401);
  });

  it('turns on, shows, and turns off for its owner only', async () => {
    const on = await set(alice);
    expect(on.res.statusCode, on.res.body).toBe(200);
    expect(on.json).toEqual({ state: 'active', ...absence });
    for (const who of [dora, bob]) {
      expect(await read(who)).toMatchObject({ state: 'off', text: '' });
      expect((await call(who, 'DELETE', PATH)).res.statusCode).toBe(204);
    }
    expect(await read(alice)).toEqual({ state: 'active', ...absence });
    expect((await call(alice, 'DELETE', PATH)).res.statusCode).toBe(204);
    expect(await read(alice)).toEqual({ state: 'off', ...absence });
  });

  it('refuses what cannot work, and an account without an address', async () => {
    const type = async (who: Who, json: object) => {
      const { res, json: body } = await set(who, json);
      return [res.statusCode, body.type];
    };
    expect(await type(alice, { lastDay: '2020-02-01' })).toEqual([400, '/problems/absence-over']);
    for (const bad of [{ timeZone: 'Mars/Olympus' }, { text: 'é'.repeat(1001) }, { html: 'x' }]) {
      expect((await type(alice, bad))[0], JSON.stringify(bad).slice(0, 40)).toBe(400);
    }
    expect(await type(bob, {})).toEqual([409, '/problems/mail-not-available']);
  });

  it('stops at the hourly limit', async () => {
    const codes: number[] = [];
    for (let n = 0; n < 21; n++) codes.push((await set(dora)).res.statusCode);
    expect(codes).toEqual([...Array.from({ length: 20 }, () => 200), 429]);
    expect((await call(dora, 'DELETE', PATH)).res.statusCode).toBe(204);
  });
});
