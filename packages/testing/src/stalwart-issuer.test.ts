import {
  createRemoteJWKSet,
  decodeProtectedHeader,
  exportJWK,
  generateKeyPair,
  jwtVerify,
  SignJWT,
} from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';

describe('createTestIssuer', () => {
  let issuer: TestIssuer;

  beforeAll(async () => {
    issuer = await createTestIssuer();
  });

  afterAll(async () => {
    await issuer.stop();
  });

  it('serves a discovery document whose issuer is its own url', async () => {
    const response = await fetch(`${issuer.url}/.well-known/openid-configuration`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    const body = (await response.json()) as { issuer: string; jwks_uri: string };
    expect(body.issuer).toBe(issuer.url);
    expect(body.jwks_uri).toBe(`${issuer.url}/jwks.json`);
  });

  it('signs ES256 access tokens that verify against its JWKS', async () => {
    const token = await issuer.sign({ sub: 'alice', aud: 'newgate-stalwart', scope: 'x' });
    const header = decodeProtectedHeader(token);
    expect(header).toMatchObject({ alg: 'ES256', typ: 'at+jwt' });
    expect(header.kid).toEqual(expect.any(String));
    const keys = createRemoteJWKSet(new URL(`${issuer.url}/jwks.json`));
    const { payload } = await jwtVerify(token, keys, {
      issuer: issuer.url,
      audience: 'newgate-stalwart',
    });
    expect(payload.sub).toBe('alice');
    expect(payload.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(payload.jti).toEqual(expect.any(String));
  });

  it('lets a test override the standard claims', async () => {
    const token = await issuer.sign({ sub: 'alice', aud: 'other', exp: 1 });
    const [, payload = ''] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as Record<
      string,
      unknown
    >;
    expect(claims).toMatchObject({ aud: 'other', exp: 1, iss: issuer.url });
  });

  it('listens on the requested port, so that a test can restart it at the same url', async () => {
    const port = Number(new URL(issuer.url).port);
    await issuer.stop();
    issuer = await createTestIssuer({ port });
    expect(issuer.url).toBe(`http://127.0.0.1:${String(port)}`);
    expect((await fetch(`${issuer.url}/jwks.json`)).status).toBe(200);
  });

  it('publishes the public part of a given key, so that another signer is trusted', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: 'module-key' };
    const own = await createTestIssuer({ privateKey: jwk });
    try {
      const jwks = (await (await fetch(`${own.url}/jwks.json`)).json()) as {
        keys: Record<string, unknown>[];
      };
      expect(jwks.keys).toEqual([expect.objectContaining({ kid: 'module-key', x: jwk.x })]);
      expect(JSON.stringify(jwks)).not.toContain(String(jwk.d));
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: 'ES256', kid: 'module-key' })
        .setIssuer(own.url)
        .sign(privateKey);
      const keys = createRemoteJWKSet(new URL(`${own.url}/jwks.json`));
      await expect(jwtVerify(token, keys, { issuer: own.url })).resolves.toBeDefined();
    } finally {
      await own.stop();
    }
  });

  it('answers 404 elsewhere', async () => {
    const response = await fetch(`${issuer.url}/token`);
    expect(response.status).toBe(404);
  });
});
