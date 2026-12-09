import {
  base64url,
  createLocalJWKSet,
  exportJWK,
  exportSPKI,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from 'jose';
import { createHmac } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  createTokenVerifier,
  discoverTokenKeys,
  InvalidTokenError,
  type TokenVerifier,
} from './token.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const AUDIENCE = 'newgate-api';
const TENANT = '0193f1a2-0000-7000-8000-00000000000a';

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;

let privateKey: KeyPair['privateKey'];
let publicKey: KeyPair['publicKey'];
let verifier: TokenVerifier;

beforeAll(async () => {
  ({ privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true }));
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: AUDIENCE,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
});

function claims(overrides: JWTPayload = {}): JWTPayload {
  return {
    typ: 'Bearer',
    tenant_id: TENANT.toUpperCase(),
    email: 'alice@acme.test',
    name: 'Alice Acme',
    ...overrides,
  };
}

async function sign(
  payload: JWTPayload = claims(),
  opts: { key?: KeyPair['privateKey']; iss?: string; aud?: string | string[]; exp?: number } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject('sub-alice')
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? [AUDIENCE, 'account'])
    .setIssuedAt(now - 5)
    .setExpirationTime(opts.exp ?? now + 300)
    .sign(opts.key ?? privateKey);
}

async function rejected(token: string): Promise<InvalidTokenError> {
  const error: unknown = await verifier.verify(token).then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(InvalidTokenError);
  return error as InvalidTokenError;
}

describe('createTokenVerifier', () => {
  it('accepts a valid access token', async () => {
    await expect(verifier.verify(await sign())).resolves.toEqual({
      subject: 'sub-alice',
      tenantId: TENANT,
      email: 'alice@acme.test',
      name: 'Alice Acme',
      authTime: null,
    });
  });

  it('reads auth_time, the moment of the last real sign-in (D-62)', async () => {
    const payload = { ...claims(), auth_time: 1_800_000_000 };
    await expect(verifier.verify(await sign(payload))).resolves.toMatchObject({
      authTime: 1_800_000_000,
    });
    const odd = { ...claims(), auth_time: 'yesterday' };
    await expect(verifier.verify(await sign(odd))).resolves.toMatchObject({ authTime: null });
  });

  it('accepts a token without name', async () => {
    const payload = claims();
    delete payload.name;
    await expect(verifier.verify(await sign(payload))).resolves.toMatchObject({ name: null });
  });

  it('rejects a token signed by another key', async () => {
    const other = await generateKeyPair('RS256');
    await rejected(await sign(claims(), { key: other.privateKey }));
  });

  it('rejects an expired token', async () => {
    await rejected(await sign(claims(), { exp: Math.floor(Date.now() / 1000) - 60 }));
  });

  it('rejects a token not yet valid', async () => {
    await rejected(await sign(claims({ nbf: Math.floor(Date.now() / 1000) + 60 })));
  });

  it('rejects another issuer', async () => {
    await rejected(await sign(claims(), { iss: 'https://evil.test/realms/newgate' }));
  });

  it('rejects a token without audience newgate-api', async () => {
    await rejected(await sign(claims(), { aud: 'newgate-web' }));
  });

  it('rejects an ID token', async () => {
    await rejected(await sign(claims({ typ: 'ID' })));
  });

  it('rejects alg none', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = base64url.encode(JSON.stringify({ alg: 'none', typ: 'JWT' }));
    const body = base64url.encode(
      JSON.stringify({
        ...claims(),
        sub: 's',
        iss: ISSUER,
        aud: AUDIENCE,
        iat: now,
        exp: now + 300,
      }),
    );
    await rejected(`${header}.${body}.`);
  });

  it('rejects HS256 signed with the public key as secret', async () => {
    const now = Math.floor(Date.now() / 1000);
    const secret = await exportSPKI(publicKey);
    const header = base64url.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: 'k1' }));
    const body = base64url.encode(
      JSON.stringify({
        ...claims(),
        sub: 's',
        iss: ISSUER,
        aud: AUDIENCE,
        iat: now,
        exp: now + 300,
      }),
    );
    const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
    await rejected(`${header}.${body}.${signature}`);
  });

  it.each([
    ['absent', undefined],
    ['not a UUID', 'acme'],
    ['nil UUID', '00000000-0000-0000-0000-000000000000'],
  ])('rejects tenant_id %s', async (_label, value) => {
    await rejected(await sign(claims({ tenant_id: value })));
  });

  it('rejects a token without email', async () => {
    await rejected(await sign(claims({ email: undefined })));
  });

  it('error message never contains the token or the reason', async () => {
    const token = await sign(claims(), { aud: 'newgate-web' });
    const error = await rejected(token);
    expect(error.message).toBe('jeton refusé');
    expect(error.reason).not.toBe('');
    expect(error.message).not.toContain(token);
  });
});

describe('discoverTokenKeys', () => {
  const fakeFetch =
    (doc: unknown): typeof fetch =>
    () =>
      Promise.resolve(Response.json(doc));

  it('rejects a discovery document for another issuer', async () => {
    await expect(
      discoverTokenKeys({
        issuer: ISSUER,
        fetch: fakeFetch({ issuer: 'https://evil.test', jwks_uri: `${ISSUER}/certs` }),
      }),
    ).rejects.toThrow(/issuer/);
  });

  it('rejects an http jwks_uri', async () => {
    await expect(
      discoverTokenKeys({
        issuer: ISSUER,
        fetch: fakeFetch({ issuer: ISSUER, jwks_uri: 'http://issuer.test/certs' }),
      }),
    ).rejects.toThrow(/jwks_uri/);
  });

  it('can discover through an internal URL, keys included, but still checks the public issuer', async () => {
    const internal = 'http://keycloak:8080/realms/newgate';
    const seen: string[] = [];
    const doc = { issuer: ISSUER, jwks_uri: `${internal}/protocol/openid-connect/certs` };
    const fetch: typeof globalThis.fetch = (url) => {
      seen.push(url instanceof Request ? url.url : url.toString());
      return Promise.resolve(Response.json(doc));
    };
    const keys = await discoverTokenKeys({ issuer: ISSUER, discoveryBase: internal, fetch });
    expect(typeof keys).toBe('function');
    expect(seen).toEqual([`${internal}/.well-known/openid-configuration`]);
    await expect(
      discoverTokenKeys({
        issuer: ISSUER,
        discoveryBase: internal,
        fetch: fakeFetch({ issuer: 'https://evil.test', jwks_uri: doc.jwks_uri }),
      }),
    ).rejects.toThrow(/issuer/);
    // En http, les clés ne viennent que de la même base interne, jamais d'ailleurs.
    await expect(
      discoverTokenKeys({
        issuer: ISSUER,
        discoveryBase: internal,
        fetch: fakeFetch({ issuer: ISSUER, jwks_uri: 'http://elsewhere:8080/certs' }),
      }),
    ).rejects.toThrow(/jwks_uri/);
  });

  it('returns a key resolver for a consistent document', async () => {
    const keys = await discoverTokenKeys({
      issuer: ISSUER,
      fetch: fakeFetch({ issuer: ISSUER, jwks_uri: `${ISSUER}/certs` }),
    });
    expect(typeof keys).toBe('function');
  });
});
