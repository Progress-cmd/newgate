import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { createLogger, createModuleDatabase, newId } from '@newgate/platform';
import { createTokenVerifier } from '@newgate/platform/http';
import {
  modulePassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '@newgate/platform/testing';
import type { FastifyInstance } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCoreApp } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const logger = createLogger({ name: 'core-test', level: 'silent' });

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let privateKey: KeyPair['privateKey'];
let verifier: ReturnType<typeof createTokenVerifier>;
let mdb: ModuleTestDatabase;
let modules: CoreModules;
let app: FastifyInstance;
let A: string;
let B: string;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: 'newgate-api',
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
      { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
    ],
  });
  modules = composeModules(['tenancy', 'identity', 'authz'], (m) => mdb.open(m));
  const tenancy = modules.tenancy;
  if (tenancy === undefined) throw new Error('tenancy absent');
  A = (await tenancy.createTenant({ kind: 'organization', name: 'Acme', planId: 'business' }))
    .tenantId;
  B = (await tenancy.createTenant({ kind: 'personal', name: 'Bob', planId: 'free' })).tenantId;
  app = await buildCoreApp({ modules, verifier, logger });
});

afterAll(async () => {
  await app.close();
  await mdb.close();
});

function token(opts: { sub: string; tenant: string; email: string; name?: string }) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    typ: 'Bearer',
    tenant_id: opts.tenant,
    email: opts.email,
    ...(opts.name === undefined ? {} : { name: opts.name }),
  })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(opts.sub)
    .setIssuer(ISSUER)
    .setAudience('newgate-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

/** Réponse de /me, ou problème RFC 9457 (champ `type`). */
interface MeBody {
  user: { id: string; email: string; displayName: string };
  tenant: { id: string; name: string; kind: string };
  entitlements: Record<string, unknown>;
  type?: string;
}

async function me(bearer: string, extra: { url?: string; headers?: Record<string, string> } = {}) {
  const res = await app.inject({
    url: extra.url ?? '/api/v1/me',
    headers: { authorization: `Bearer ${bearer}`, ...extra.headers },
  });
  return { res, body: JSON.parse(res.body) as MeBody };
}

describe('GET /api/v1/me', () => {
  it('GET /api/v1/me without token is 401 problem+json', async () => {
    const res = await app.inject({ url: '/api/v1/me' });
    expect(res.statusCode).toBe(401);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.headers['www-authenticate']).toMatch(/^Bearer/);
  });

  it('GET /api/v1/me provisions the user on first call', async () => {
    const t = await token({ sub: newId(), tenant: A, email: 'alice@acme.test', name: 'Alice' });
    const first = await me(t);
    expect(first.res.statusCode).toBe(200);
    expect(first.body).toMatchObject({
      user: { email: 'alice@acme.test', displayName: 'Alice' },
      tenant: { id: A, name: 'Acme', kind: 'organization' },
      entitlements: { maxMembers: 1000, ssoSaml: true },
    });
    const second = await me(t);
    expect(second.body.user.id).toBe(first.body.user.id);
  });

  it('GET /api/v1/me never exposes keycloakSub or planId', async () => {
    const sub = newId();
    const { res } = await me(await token({ sub, tenant: A, email: 'carol@acme.test' }));
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain(sub);
    expect(res.body).not.toMatch(/keycloakSub|planId|business/);
  });

  it('tenant comes from the token only', async () => {
    const t = await token({ sub: newId(), tenant: A, email: 'dave@acme.test' });
    const { res, body } = await me(t, {
      url: `/api/v1/me?tenant_id=${B}`,
      headers: { 'x-tenant-id': B },
    });
    expect(res.statusCode).toBe(200);
    expect(body.tenant.id).toBe(A);
  });

  it('tenants are isolated', async () => {
    const a = await me(await token({ sub: newId(), tenant: A, email: 'erin@acme.test' }));
    const b = await me(await token({ sub: newId(), tenant: B, email: 'bob@perso.test' }));
    expect(a.body.tenant.id).toBe(A);
    expect(b.body.tenant).toEqual({ id: B, name: 'Bob', kind: 'personal' });
    expect(b.body.user.id).not.toBe(a.body.user.id);
  });

  it('unknown tenant is 403 and creates nothing', async () => {
    const ghost = newId();
    const sub = newId();
    const { res, body } = await me(await token({ sub, tenant: ghost, email: 'ghost@x.test' }));
    expect(res.statusCode).toBe(403);
    expect(body.type).toBe('/problems/tenant-not-provisioned');
    const identity = modules.identity;
    if (identity === undefined) throw new Error('identity absent');
    expect(await identity.getUserBySub(ghost as never, sub)).toBeNull();
  });

  it('sub bound to another tenant is 409 account-conflict', async () => {
    const tenancy = modules.tenancy;
    if (tenancy === undefined) throw new Error('tenancy absent');
    const C = (await tenancy.createTenant({ kind: 'organization', name: 'Corp', planId: 'pro' }))
      .tenantId;
    const sub = newId();
    expect(
      (await me(await token({ sub, tenant: A, email: 'frank@acme.test' }))).res.statusCode,
    ).toBe(200);
    const { res, body } = await me(await token({ sub, tenant: C, email: 'frank@corp.test' }));
    expect(res.statusCode).toBe(409);
    expect(body.type).toBe('/problems/account-conflict');
    expect(res.body).not.toContain(A);
  });

  it('member limit is 403', async () => {
    // B (personnel) a déjà un membre (test « tenants are isolated »).
    const { res, body } = await me(await token({ sub: newId(), tenant: B, email: 'x@perso.test' }));
    expect(res.statusCode).toBe(403);
    expect(body.type).toBe('/problems/member-limit-reached');
  });

  it('concurrent first calls create one user', async () => {
    const t = await token({ sub: newId(), tenant: A, email: 'grace@acme.test' });
    const results = await Promise.all(Array.from({ length: 5 }, () => me(t)));
    expect(results.map((r) => r.res.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.user.id)).size).toBe(1);
  });

  it('concurrent first calls on a personal tenant create one user', async () => {
    const tenancy = modules.tenancy;
    if (tenancy === undefined) throw new Error('tenancy absent');
    const solo = (await tenancy.createTenant({ kind: 'personal', name: 'Solo', planId: 'free' }))
      .tenantId;
    const t = await token({ sub: newId(), tenant: solo, email: 'solo@perso.test' });
    const results = await Promise.all(Array.from({ length: 5 }, () => me(t)));
    expect(results.map((r) => r.res.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(results.map((r) => r.body.user.id)).size).toBe(1);
  });

  it('profiles Keycloak accepts never cause a 500', async () => {
    const long = await me(
      await token({ sub: newId(), tenant: A, email: 'long@acme.test', name: 'N'.repeat(300) }),
    );
    expect(long.res.statusCode).toBe(200);
    expect(long.body.user.displayName).toHaveLength(200);
    const blank = await me(
      await token({ sub: newId(), tenant: A, email: 'blank@acme.test', name: '   ' }),
    );
    expect(blank.res.statusCode).toBe(200);
    expect(blank.body.user.displayName).toBe('blank@acme.test');
    const idn = await me(await token({ sub: newId(), tenant: A, email: 'jose@exämple.test' }));
    expect(idn.res.statusCode).toBe(200);
  });

  it('an unusable profile is a 403 problem, not a 500', async () => {
    const { res, body } = await me(
      await token({ sub: newId(), tenant: A, email: `${'x'.repeat(330)}@acme.test` }),
    );
    expect(res.statusCode).toBe(403);
    expect(body.type).toBe('/problems/invalid-profile');
  });

  it('responses carry x-request-id and cache-control no-store', async () => {
    const { res } = await me(await token({ sub: newId(), tenant: A, email: 'heidi@acme.test' }));
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers['cache-control']).toBe('no-store');
    const unauthenticated = await app.inject({ url: '/api/v1/me' });
    expect(unauthenticated.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(unauthenticated.headers['cache-control']).toBe('no-store');
  });

  it('unknown API route is a 404 problem', async () => {
    const t = await token({ sub: newId(), tenant: A, email: 'ivan@acme.test' });
    const { res, body } = await me(t, { url: '/api/v1/nope' });
    expect(res.statusCode).toBe(404);
    expect(body.type).toBe('/problems/not-found');
  });
});

describe('per-IP rate limit (A1, D-51)', () => {
  it('counts requests without a token and unknown routes, never the health probes', async () => {
    const limited = await buildCoreApp({
      modules,
      verifier,
      logger,
      limits: { perIpPerMinute: 3 },
    });
    try {
      for (let i = 0; i < 2; i += 1) {
        expect((await limited.inject({ url: '/api/v1/me' })).statusCode).toBe(401);
      }
      expect((await limited.inject({ url: '/api/v1/nope' })).statusCode).toBe(404);
      const refused = await limited.inject({ url: '/api/v1/me' });
      expect(refused.statusCode).toBe(429);
      expect(refused.headers['retry-after']).toMatch(/^[1-9][0-9]*$/);
      expect(refused.headers['x-request-id']).toBeDefined();
      expect(refused.headers['cache-control']).toBe('no-store');
      expect((await limited.inject({ url: '/elsewhere' })).statusCode).toBe(429);
      for (let i = 0; i < 5; i += 1) {
        expect((await limited.inject({ url: '/health/live' })).statusCode).toBe(200);
      }
    } finally {
      await limited.close();
    }
  });
});

describe('OpenAPI and health', () => {
  it('openapi.json is public and describes /me', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' });
    expect(res.statusCode).toBe(200);
    const doc = JSON.parse(res.body) as {
      openapi: string;
      paths: Record<string, Record<string, unknown>>;
    };
    expect(doc.openapi).toMatch(/^3\.1/);
    const get = doc.paths['/api/v1/me']?.get;
    expect(get).toBeDefined();
    expect(JSON.stringify(get)).not.toContain('keycloakSub');
    expect(doc.paths['/api/v1/openapi.json']).toBeUndefined();
  });

  it('health endpoints', async () => {
    expect((await app.inject({ url: '/health/live' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/health/ready' })).statusCode).toBe(200);

    const db = createModuleDatabase({
      module: 'tenancy',
      connectionString: mdb.env.db.urlFor('ng_tenancy', modulePassword('tenancy')),
    });
    const lonely = await buildCoreApp({
      modules: composeModules(['tenancy'], () => db),
      verifier,
      logger,
    });
    try {
      expect((await lonely.inject({ url: '/health/ready' })).statusCode).toBe(200);
      await db.close();
      const res = await lonely.inject({ url: '/health/ready' });
      expect(res.statusCode).toBe(503);
      expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    } finally {
      await lonely.close();
    }
  });
});
