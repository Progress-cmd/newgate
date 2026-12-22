import Fastify, { type FastifyBaseLogger } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Writable } from 'node:stream';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { newId } from '../ids.ts';
import { createLogger } from '../logger.ts';
import { registerAuthentication, requireAuth } from './authentication.ts';
import { type AnyFastifyInstance, ProblemError, registerProblemHandling } from './problem.ts';
import { createTokenVerifier, type TokenVerifier } from './token.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const TENANT = '0193f1a2-0000-7000-8000-00000000000a';

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let privateKey: KeyPair['privateKey'];
let verifier: TokenVerifier;
let logs: string[];
let app: AnyFastifyInstance | undefined;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: 'newgate-api',
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

afterEach(async () => {
  await app?.close();
  app = undefined;
});

function token(aud = 'newgate-api'): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ typ: 'Bearer', tenant_id: TENANT, email: 'alice@acme.test' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('sub-alice')
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

async function build(): Promise<AnyFastifyInstance> {
  logs = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      logs.push(chunk.toString());
      cb();
    },
  });
  // Typé FastifyBaseLogger : avec le type pino complet, l'instance n'est plus assignable à AnyFastifyInstance.
  const loggerInstance: FastifyBaseLogger = createLogger({
    name: 'http-test',
    level: 'debug',
    destination,
  });
  const instance = Fastify({
    loggerInstance,
    genReqId: () => newId(),
  }).withTypeProvider<ZodTypeProvider>();
  instance.setValidatorCompiler(validatorCompiler);
  instance.setSerializerCompiler(serializerCompiler);
  registerProblemHandling(instance);
  await instance.register(
    (api, _opts, done) => {
      registerAuthentication(api, { verifier });
      const typed = api.withTypeProvider<ZodTypeProvider>();
      typed.get('/public', { config: { public: true } }, () => ({ ok: true }));
      typed.get('/me', (request) => ({ subject: requireAuth(request).subject }));
      typed.post(
        '/items',
        { config: { public: true }, schema: { body: z.object({ email: z.email() }) } },
        () => ({ ok: true }),
      );
      typed.get('/boom', { config: { public: true } }, () => {
        throw new Error('SELECT secret FROM t');
      });
      typed.get('/problem', { config: { public: true } }, () => {
        throw new ProblemError({ status: 409, slug: 'conflict-x', title: 'Conflit', detail: 'd' });
      });
      typed.get('/extended', { config: { public: true } }, () => {
        throw new ProblemError({
          status: 409,
          slug: 'with-extension',
          title: 'Titre',
          detail: 'texte humain',
          extensions: {
            reason: 'encrypted',
            type: 'pirate',
            title: 'pirate',
            status: '1',
            detail: 'pirate',
            instance: 'pirate',
            requestId: 'pirate',
          },
        });
      });
      done();
    },
    { prefix: '/api/v1' },
  );
  app = instance;
  return instance;
}

function expectProblem(
  res: { statusCode: number; headers: Record<string, unknown>; body: string },
  status: number,
  slug: string,
): Record<string, unknown> {
  expect(res.statusCode).toBe(status);
  expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
  const body = JSON.parse(res.body) as Record<string, unknown>;
  expect(body).toMatchObject({ type: `/problems/${slug}`, status });
  expect(typeof body.title).toBe('string');
  expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
  return body;
}

describe('registerProblemHandling', () => {
  it('maps ProblemError to problem+json', async () => {
    const res = await (await build()).inject({ url: '/api/v1/problem' });
    const body = expectProblem(res, 409, 'conflict-x');
    expect(body).toMatchObject({ title: 'Conflit', detail: 'd' });
  });

  it('serializes extension members at the top level, without overriding the standard ones', async () => {
    const res = await (await build()).inject({ url: '/api/v1/extended' });
    const body = expectProblem(res, 409, 'with-extension');
    expect(body).toMatchObject({ reason: 'encrypted', title: 'Titre', detail: 'texte humain' });
    expect(body).not.toHaveProperty('instance');
    expect(res.body).not.toContain('pirate');
  });

  it('validation errors list path and code only', async () => {
    const res = await (
      await build()
    ).inject({ method: 'POST', url: '/api/v1/items', payload: { email: 'secret@x' } });
    const body = expectProblem(res, 400, 'validation-failed');
    expect(body.errors).toEqual([{ path: 'body/email', code: 'invalid_format' }]);
    expect(res.body).not.toContain('secret@x');
  });

  it('malformed JSON is a 400 problem', async () => {
    const res = await (
      await build()
    ).inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { 'content-type': 'application/json' },
      payload: '{"email": "secret',
    });
    expectProblem(res, 400, 'bad-request');
    expect(res.body).not.toContain('secret');
  });

  it('unsupported content type is a 415 problem', async () => {
    const res = await (
      await build()
    ).inject({
      method: 'POST',
      url: '/api/v1/items',
      headers: { 'content-type': 'application/x-unknown' },
      payload: 'x',
    });
    expectProblem(res, 415, 'unsupported-media-type');
  });

  it('unknown route is a 404 problem', async () => {
    const res = await (await build()).inject({ url: '/nowhere' });
    expectProblem(res, 404, 'not-found');
  });

  it('unexpected errors are a bare 500', async () => {
    const res = await (await build()).inject({ url: '/api/v1/boom' });
    const body = expectProblem(res, 500, 'internal-error');
    expect(res.body).not.toContain('SELECT');
    expect(res.body).not.toContain('secret');
    expect(body.detail).toBeUndefined();
    expect(logs.join('')).toContain(String(body.requestId));
  });
});

describe('registerAuthentication', () => {
  it('requires a bearer token', async () => {
    const res = await (await build()).inject({ url: '/api/v1/me' });
    expectProblem(res, 401, 'unauthenticated');
    expect(res.headers['www-authenticate']).toBe('Bearer realm="newgate"');
  });

  it('rejects a non-bearer scheme', async () => {
    const res = await (
      await build()
    ).inject({ url: '/api/v1/me', headers: { authorization: 'Basic YTpi' } });
    expectProblem(res, 401, 'unauthenticated');
  });

  it('rejects a bad token without saying why', async () => {
    const bad = await token('newgate-web');
    const res = await (
      await build()
    ).inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${bad}` } });
    const body = expectProblem(res, 401, 'unauthenticated');
    expect(res.headers['www-authenticate']).toBe('Bearer realm="newgate", error="invalid_token"');
    expect(body.detail).toBeUndefined();
    expect(res.body).not.toMatch(/aud|claim|ERR_/i);
  });

  it('public routes skip authentication', async () => {
    const res = await (await build()).inject({ url: '/api/v1/public' });
    expect(res.statusCode).toBe(200);
  });

  it('sets request.auth for a valid token', async () => {
    const res = await (
      await build()
    ).inject({ url: '/api/v1/me', headers: { authorization: `bearer ${await token()}` } });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ subject: 'sub-alice' });
  });

  it('never logs the token', async () => {
    const instance = await build();
    const good = await token();
    const bad = await token('newgate-web');
    await instance.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${good}` } });
    await instance.inject({ url: '/api/v1/me', headers: { authorization: `Bearer ${bad}` } });
    const all = logs.join('');
    expect(all).not.toContain(good);
    expect(all).not.toContain(bad);
    expect(all).not.toContain(good.split('.')[1]);
  });
});
