import { randomUUID } from 'node:crypto';
import { decodeJwt, decodeProtectedHeader, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { ADDRESS_SERVICE_ID, createTokenIssuer, type TokenIssuer } from './token-issuer.ts';

const ISSUER = 'http://127.0.0.1:18091';
const DOMAIN = 'dav.example.test';

let issuer: TokenIssuer;
let publicKey: Awaited<ReturnType<typeof generateKeyPair>>['publicKey'];

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  publicKey = pair.publicKey;
  issuer = createTokenIssuer({
    issuerUrl: ISSUER,
    accountDomain: DOMAIN,
    privateKey: { ...(await exportJWK(pair.privateKey)), kid: 'k-1' },
  });
});

const account = () => `${randomUUID()}@${DOMAIN}`;

describe('createTokenIssuer', () => {
  it('signs an ES256 at+jwt for one account, one scope and 60 seconds', async () => {
    const sub = account();
    const token = await issuer.sign(sub, ['calendars']);
    expect(decodeProtectedHeader(token)).toEqual({ alg: 'ES256', typ: 'at+jwt', kid: 'k-1' });
    const { payload } = await jwtVerify(token, publicKey, {
      issuer: ISSUER,
      audience: 'newgate-stalwart',
    });
    expect(payload.sub).toBe(sub);
    expect(payload.scope).toBe('urn:ietf:params:oauth:scope:calendars');
    expect(payload.client_id).toBe('newgate-core');
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
    expect(payload.jti).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('uses the full scope names of Stalwart (D-68)', async () => {
    const scope = async (s: 'calendars' | 'contacts' | 'mail' | 'security') =>
      decodeJwt(await issuer.sign(account(), [s])).scope;
    expect(await scope('contacts')).toBe('urn:ietf:params:oauth:scope:contacts');
    expect(await scope('mail')).toBe('urn:ietf:params:oauth:scope:mail');
    expect(await scope('security')).toBe('urn:stalwart:oauth:scope:security');
  });

  it('signs the four scopes together only for app-password creation (D-68, D-75)', async () => {
    const token = await issuer.sign(account(), ['security', 'calendars', 'contacts', 'mail']);
    expect(String(decodeJwt(token).scope).split(' ').sort()).toEqual([
      'urn:ietf:params:oauth:scope:calendars',
      'urn:ietf:params:oauth:scope:contacts',
      'urn:ietf:params:oauth:scope:mail',
      'urn:stalwart:oauth:scope:security',
    ]);
  });

  it.each([
    [[]],
    [['calendars', 'contacts']],
    [['security', 'calendars']],
    [['security', 'calendars', 'contacts']],
    [['mail', 'security']],
    [['full']],
    [['calendars', 'calendars']],
  ])('refuses the scope set %j (T17)', async (scopes) => {
    await expect(issuer.sign(account(), scopes as never)).rejects.toThrow();
  });

  it.each([
    'alice@dav.example.test',
    `${randomUUID()}@other.test`,
    randomUUID(),
    `${randomUUID()}@${DOMAIN}\n`,
    `${randomUUID().toUpperCase()}@${DOMAIN}`,
  ])('refuses the account name %j (T17)', async (sub) => {
    await expect(issuer.sign(sub, ['calendars'])).rejects.toThrow();
  });

  it('signs the full scope for the addresses account only, 60 seconds (D-105)', async () => {
    const payload = decodeJwt(await issuer.signAddressService());
    expect(payload.sub).toBe(`${ADDRESS_SERVICE_ID}@${DOMAIN}`);
    expect(payload.scope).toBe('urn:stalwart:oauth:scope:full');
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(60);
  });

  it('writes the messages of NewGate with the mail scope only', async () => {
    const payload = decodeJwt(await issuer.signServiceMail());
    expect(payload.sub).toBe(`${ADDRESS_SERVICE_ID}@${DOMAIN}`);
    expect(payload.scope).toBe('urn:ietf:params:oauth:scope:mail');
  });

  it('refuses the addresses account as an ordinary one', async () => {
    await expect(issuer.sign(`${ADDRESS_SERVICE_ID}@${DOMAIN}`, ['mail'])).rejects.toThrow();
  });

  it('refuses a key that is not a private P-256 key with a kid', async () => {
    const pair = await generateKeyPair('ES256', { extractable: true });
    const make = (privateKey: Record<string, unknown>) =>
      createTokenIssuer({ issuerUrl: ISSUER, accountDomain: DOMAIN, privateKey });
    const publicJwk = { ...(await exportJWK(pair.publicKey)), kid: 'k' };
    const noKid = await exportJWK(pair.privateKey);
    expect(() => make(publicJwk)).toThrow();
    expect(() => make(noKid)).toThrow();
  });
});
