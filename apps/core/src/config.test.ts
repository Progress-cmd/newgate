import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadCoreConfig } from './config.ts';

const URLS = {
  NEWGATE_DATABASE_URL_TENANCY: 'postgres://ng_tenancy:p@db/newgate',
  NEWGATE_DATABASE_URL_IDENTITY: 'postgres://ng_identity:p@db/newgate',
  NEWGATE_DATABASE_URL_AUTHZ: 'postgres://ng_authz:p@db/newgate',
};
const ISSUER = 'https://auth.example.test/realms/newgate';

function keysOf(fn: () => unknown): string[] {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as ConfigError).issues.map((i) => i.key);
  }
  throw new Error('ConfigError attendue');
}

describe('loadCoreConfig', () => {
  it('requires an https issuer', () => {
    expect(keysOf(() => loadCoreConfig({ ...URLS }))).toContain('NEWGATE_OIDC_ISSUER');
    expect(
      keysOf(() =>
        loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: 'http://auth.example.test/realms/newgate' }),
      ),
    ).toContain('NEWGATE_OIDC_ISSUER');
  });

  it('requires a database URL per enabled module', () => {
    expect(
      keysOf(() =>
        loadCoreConfig({
          NEWGATE_OIDC_ISSUER: ISSUER,
          NEWGATE_MODULES: 'tenancy,identity',
          NEWGATE_DATABASE_URL_TENANCY: URLS.NEWGATE_DATABASE_URL_TENANCY,
        }),
      ),
    ).toEqual(['NEWGATE_DATABASE_URL_IDENTITY']);
  });

  it('refuses identity without tenancy', () => {
    expect(
      keysOf(() =>
        loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: ISSUER, NEWGATE_MODULES: 'identity' }),
      ),
    ).toEqual(['NEWGATE_MODULES']);
  });

  it('applies defaults', () => {
    expect(loadCoreConfig({ ...URLS, NEWGATE_OIDC_ISSUER: ISSUER })).toEqual({
      modules: ['tenancy', 'identity', 'authz'],
      databaseUrls: {
        tenancy: URLS.NEWGATE_DATABASE_URL_TENANCY,
        identity: URLS.NEWGATE_DATABASE_URL_IDENTITY,
        authz: URLS.NEWGATE_DATABASE_URL_AUTHZ,
      },
      oidc: { issuer: ISSUER, audience: 'newgate-api' },
      http: { host: '127.0.0.1', port: 3000 },
      logLevel: 'info',
    });
  });

  it('accepts port 0 and an explicit host', () => {
    const config = loadCoreConfig({
      ...URLS,
      NEWGATE_OIDC_ISSUER: ISSUER,
      NEWGATE_HTTP_PORT: '0',
      NEWGATE_HTTP_HOST: '0.0.0.0',
    });
    expect(config.http).toEqual({ host: '0.0.0.0', port: 0 });
  });
});
