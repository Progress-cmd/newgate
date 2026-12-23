import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError } from '@newgate/platform';
import { exportJWK, generateKeyPair } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadMailConfig } from './config.ts';

const dir = mkdtempSync(join(tmpdir(), 'mail-config-'));
const keyFile = join(dir, 'key.json');
let d = '';

const env = (overrides: Record<string, string | undefined> = {}) => ({
  NEWGATE_STALWART_JMAP_URL: 'http://newgate-stalwart:8080/',
  NEWGATE_STALWART_ISSUER: 'http://newgate-stalwart-issuer:8080',
  NEWGATE_STALWART_TOKEN_KEY_FILE: keyFile,
  NEWGATE_STALWART_ACCOUNT_DOMAIN: 'dav.example.org',
  NEWGATE_DAV_URL: 'https://dav.example.org',
  ...overrides,
});

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'prod-1' };
  d = String(jwk.d);
  writeFileSync(keyFile, JSON.stringify(jwk));
});

describe('loadMailConfig', () => {
  it('reads the Stalwart addresses, the account domain and the signing key file', () => {
    const config = loadMailConfig(env());
    expect(config).toMatchObject({
      jmapUrl: 'http://newgate-stalwart:8080',
      issuerUrl: 'http://newgate-stalwart-issuer:8080',
      accountDomain: 'dav.example.org',
      davUrl: 'https://dav.example.org',
    });
    expect(config.privateKey.kid).toBe('prod-1');
  });

  it('reads the mail domains, the primary one first, and none without the mail section', () => {
    expect(loadMailConfig(env()).mailDomains).toEqual([]);
    expect(
      loadMailConfig(env({ NEWGATE_MAIL_DOMAINS: 'example.org,ancien.example.org' })).mailDomains,
    ).toEqual(['example.org', 'ancien.example.org']);
    expect(() =>
      loadMailConfig(env({ NEWGATE_MAIL_DOMAINS: 'example.org, pas un domaine' })),
    ).toThrow(ConfigError);
  });

  it('opens the creation of addresses to no one by default (D-105)', () => {
    expect(loadMailConfig(env())).toMatchObject({ addressesOpenTo: [], managedAddresses: [] });
    const tenant = '0190c3d2-0000-7000-8000-0000000000aa';
    expect(
      loadMailConfig(
        env({
          NEWGATE_MAIL_OPEN_TO: tenant,
          NEWGATE_MAIL_MANAGED_ADDRESSES: 'alice@example.org,contact@example.org',
        }),
      ),
    ).toMatchObject({
      addressesOpenTo: [tenant],
      managedAddresses: ['alice@example.org', 'contact@example.org'],
    });
    for (const wrong of [
      { NEWGATE_MAIL_OPEN_TO: 'tous' },
      { NEWGATE_MAIL_MANAGED_ADDRESSES: 'x' },
    ]) {
      expect(() => loadMailConfig(env(wrong))).toThrow(ConfigError);
    }
  });

  it('names the missing variables', () => {
    const error = (() => {
      try {
        loadMailConfig(env({ NEWGATE_STALWART_JMAP_URL: undefined, NEWGATE_DAV_URL: 'http://x' }));
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).issues.map((i) => i.key).sort()).toEqual([
      'NEWGATE_DAV_URL',
      'NEWGATE_STALWART_JMAP_URL',
    ]);
  });

  it('refuses an unreadable or public key without quoting it', () => {
    const publicFile = join(dir, 'public.json');
    writeFileSync(
      publicFile,
      JSON.stringify({ kty: 'EC', crv: 'P-256', x: 'a', y: 'b', kid: 'k' }),
    );
    for (const file of [join(dir, 'missing.json'), publicFile]) {
      expect(() => loadMailConfig(env({ NEWGATE_STALWART_TOKEN_KEY_FILE: file }))).toThrow(
        ConfigError,
      );
    }
    writeFileSync(join(dir, 'nokid.json'), JSON.stringify({ kty: 'EC', crv: 'P-256', d }));
    const error = (() => {
      try {
        loadMailConfig(env({ NEWGATE_STALWART_TOKEN_KEY_FILE: join(dir, 'nokid.json') }));
      } catch (e) {
        return e;
      }
    })();
    expect(String(error)).not.toContain(d);
  });

  it('reads the key from NEWGATE_STALWART_TOKEN_KEY, as the production stack passes it', async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true });
    const jwk = { ...(await exportJWK(privateKey)), kid: 'inline-1' };
    const config = loadMailConfig(
      env({
        NEWGATE_STALWART_TOKEN_KEY_FILE: undefined,
        NEWGATE_STALWART_TOKEN_KEY: JSON.stringify(jwk),
      }),
    );
    expect(config.privateKey.kid).toBe('inline-1');
  });

  it('wants exactly one source for the key, and never quotes an inline one', () => {
    const both = env({ NEWGATE_STALWART_TOKEN_KEY: '{}' });
    const neither = env({ NEWGATE_STALWART_TOKEN_KEY_FILE: undefined });
    for (const value of [both, neither]) expect(() => loadMailConfig(value)).toThrow(ConfigError);
    const secret = JSON.stringify({ kty: 'EC', crv: 'P-256', d });
    const error = (() => {
      try {
        loadMailConfig(
          env({ NEWGATE_STALWART_TOKEN_KEY_FILE: undefined, NEWGATE_STALWART_TOKEN_KEY: secret }),
        );
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).not.toContain(d);
    expect(JSON.stringify((error as ConfigError).issues)).not.toContain(d);
  });

  it('refuses an account domain that is not a plain host name', () => {
    for (const domain of ['Dav.Example.org', 'dav example.org', 'localhost', '-x.org']) {
      expect(() => loadMailConfig(env({ NEWGATE_STALWART_ACCOUNT_DOMAIN: domain }))).toThrow(
        ConfigError,
      );
    }
  });
});
