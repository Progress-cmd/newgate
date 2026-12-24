// Limitation de débit (A1, D-51) : par IP avant l'authentification, par utilisateur après.
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { registerProblemHandling } from './problem.ts';
import { keyedRateLimit, registerRateLimit, userRateLimit } from './rate-limit.ts';
import type { AccessTokenClaims } from './token.ts';

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function build(trustedProxies: string[], perIpPerMinute = 3): Promise<FastifyInstance> {
  app = Fastify({ trustProxy: trustedProxies.length === 0 ? false : trustedProxies });
  registerProblemHandling(app);
  await registerRateLimit(app, { perIpPerMinute });
  app.get('/x', () => ({ ok: true }));
  app.get('/health', { config: { rateLimit: false } }, () => ({ ok: true }));
  return app;
}

function get(target: FastifyInstance, url: string, forwardedFor?: string) {
  return target.inject({
    method: 'GET',
    url,
    ...(forwardedFor === undefined ? {} : { headers: { 'x-forwarded-for': forwardedFor } }),
  });
}

describe('per-IP rate limit', () => {
  it('answers 429 with Retry-After and an RFC 9457 problem past the limit', async () => {
    const target = await build([]);
    for (let i = 0; i < 3; i += 1) expect((await get(target, '/x')).statusCode).toBe(200);
    const res = await get(target, '/x');
    expect(res.statusCode).toBe(429);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.headers['retry-after']).toMatch(/^[1-9][0-9]*$/);
    expect(res.json()).toMatchObject({ type: '/problems/rate-limited', status: 429 });
  });

  it('ignores X-Forwarded-For when the peer is not a trusted proxy', async () => {
    const target = await build([]);
    for (let i = 0; i < 3; i += 1) await get(target, '/x', `10.0.0.${String(i)}`);
    expect((await get(target, '/x', '10.0.0.99')).statusCode).toBe(429);
  });

  it('counts each forwarded client separately behind a trusted proxy', async () => {
    const target = await build(['127.0.0.0/8']);
    for (let i = 0; i < 3; i += 1) await get(target, '/x', '10.0.0.1');
    expect((await get(target, '/x', '10.0.0.2')).statusCode).toBe(200);
    expect((await get(target, '/x', '10.0.0.1')).statusCode).toBe(429);
  });

  it('leaves routes that opt out unlimited', async () => {
    const target = await build([], 1);
    for (let i = 0; i < 5; i += 1) expect((await get(target, '/health')).statusCode).toBe(200);
  });
});

describe('per-IP rate limit: before anything else (A1)', () => {
  it('counts requests refused by an authentication hook, and unknown routes', async () => {
    const target = await build([], 3);
    await target.register((child, _opts, done) => {
      child.addHook('onRequest', (_request, reply, next) => {
        void reply.code(401).send({ refused: true });
        next();
      });
      child.get('/private', () => ({ ok: true }));
      done();
    });
    for (let i = 0; i < 3; i += 1) expect((await get(target, '/private')).statusCode).toBe(401);
    expect((await get(target, '/private')).statusCode).toBe(429);

    const other = await build([], 3);
    for (let i = 0; i < 3; i += 1) expect((await get(other, '/nope')).statusCode).toBe(404);
    expect((await get(other, '/nope')).statusCode).toBe(429);
  });

  it('shares one counter for a whole IPv6 /64 and for an IPv4-mapped address', async () => {
    const target = await build([], 2);
    const from = (remoteAddress: string) =>
      target.inject({ method: 'GET', url: '/x', remoteAddress });
    expect((await from('2001:db8:1:2::1')).statusCode).toBe(200);
    expect((await from('2001:db8:1:2::2')).statusCode).toBe(200);
    expect((await from('2001:db8:1:2:ffff::9')).statusCode).toBe(429);
    expect((await from('2001:db8:1:3::1')).statusCode).toBe(200);
    expect((await from('203.0.113.7')).statusCode).toBe(200);
    expect((await from('::ffff:203.0.113.7')).statusCode).toBe(200);
    expect((await from('203.0.113.7')).statusCode).toBe(429);
  });
});

describe('per-user rate limit', () => {
  it('limits each authenticated user separately', async () => {
    const target = await build([], 100);
    target.decorateRequest('auth', null);
    target.addHook('onRequest', (request, _reply, done) => {
      const sub = request.headers['x-user'];
      request.auth = { subject: sub, tenantId: 't1' } as unknown as AccessTokenClaims;
      done();
    });
    target.get(
      '/limited',
      { preHandler: userRateLimit(target, { name: 'test', perMinute: 2 }) },
      () => ({}),
    );
    const as = (user: string) =>
      target.inject({ method: 'GET', url: '/limited', headers: { 'x-user': user } });
    expect((await as('alice')).statusCode).toBe(200);
    expect((await as('alice')).statusCode).toBe(200);
    const third = await as('alice');
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ type: '/problems/rate-limited' });
    expect((await as('bob')).statusCode).toBe(200);
  });
});

describe('rate limit by a key of the caller', () => {
  it('counts each key apart, on routes out of the per-IP limit', async () => {
    const target = await build([], 1);
    const limit = keyedRateLimit(target, { name: 'session', perMinute: 2 });
    target.get('/s/:key', { config: { rateLimit: false } }, async (request) => {
      await limit(request, (request.params as { key: string }).key);
      return {};
    });
    const statuses: number[] = [];
    for (const key of ['a', 'a', 'a', 'b']) {
      statuses.push((await get(target, `/s/${key}`)).statusCode);
    }
    expect(statuses).toEqual([200, 200, 429, 200]);
    const refused = await get(target, '/s/a');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.json()).toMatchObject({ type: '/problems/rate-limited' });
  });

  it('counts over an hour when asked to', async () => {
    const target = await build([], 100);
    const limit = keyedRateLimit(target, { name: 'hourly', perHour: 1 });
    target.get('/h', async (request) => {
      await limit(request, 'a');
      return {};
    });
    expect((await get(target, '/h')).statusCode).toBe(200);
    const refused = await get(target, '/h');
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(60);
  });
});

describe('per-user hourly rate limit', () => {
  it('counts over an hour, not a minute (D-62)', async () => {
    const target = await build([], 100);
    target.decorateRequest('auth', null);
    target.addHook('onRequest', (request, _reply, done) => {
      request.auth = { subject: 'alice', tenantId: 't1' } as unknown as AccessTokenClaims;
      done();
    });
    target.post(
      '/create',
      { preHandler: userRateLimit(target, { name: 'h', perHour: 2 }) },
      () => ({}),
    );
    const post = () => target.inject({ method: 'POST', url: '/create' });
    expect((await post()).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(200);
    const third = await post();
    expect(third.statusCode).toBe(429);
    expect(Number(third.headers['retry-after'])).toBeGreaterThan(60);
  });
});

describe('rate limit counters', () => {
  it('keeps a client counter while many other addresses come and go (no eviction)', async () => {
    const target = await build([], 2);
    const from = (remoteAddress: string) =>
      target.inject({ method: 'GET', url: '/x', remoteAddress });
    expect((await from('192.0.2.1')).statusCode).toBe(200);
    expect((await from('192.0.2.1')).statusCode).toBe(200);
    for (let i = 0; i < 6000; i += 1) {
      await from(`10.${String(i >> 16)}.${String((i >> 8) & 255)}.${String(i & 255)}`);
    }
    expect((await from('192.0.2.1')).statusCode).toBe(429);
  }, 60_000);
});
