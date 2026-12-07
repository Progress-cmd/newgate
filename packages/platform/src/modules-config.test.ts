import { describe, expect, it } from 'vitest';
import { ConfigError } from './config.ts';
import { moduleDatabaseUrls, parseModuleList } from './modules-config.ts';

const opts = {
  available: ['tenancy', 'identity', 'authz'],
  requires: { identity: ['tenancy'] },
  fallback: ['tenancy', 'identity', 'authz'],
};

function configError(fn: () => unknown): ConfigError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return error as ConfigError;
  }
  throw new Error('ConfigError attendue');
}

describe('parseModuleList', () => {
  it('defaults to fallback', () => {
    expect(parseModuleList(undefined, opts)).toEqual(['tenancy', 'identity', 'authz']);
    expect(parseModuleList('  ', opts)).toEqual(['tenancy', 'identity', 'authz']);
  });

  it('orders and deduplicates', () => {
    expect(parseModuleList(' identity, tenancy,identity', opts)).toEqual(['tenancy', 'identity']);
  });

  it('rejects an unknown module', () => {
    const error = configError(() => parseModuleList('tenancy,drive', opts));
    expect(error.issues).toEqual([{ key: 'NEWGATE_MODULES', message: 'unknown module' }]);
  });

  it('rejects a missing dependency', () => {
    const error = configError(() => parseModuleList('identity', opts));
    expect(error.issues[0]?.key).toBe('NEWGATE_MODULES');
    expect(error.message).toContain('tenancy');
  });
});

describe('moduleDatabaseUrls', () => {
  it('reads one URL per module', () => {
    const env = {
      NEWGATE_DATABASE_URL_TENANCY: 'postgres://ng_tenancy:p@db/newgate',
      NEWGATE_DATABASE_URL_IDENTITY: 'postgresql://ng_identity:p@db/newgate',
    };
    expect(moduleDatabaseUrls(env, ['tenancy', 'identity'], 'NEWGATE_DATABASE_URL')).toEqual({
      tenancy: env.NEWGATE_DATABASE_URL_TENANCY,
      identity: env.NEWGATE_DATABASE_URL_IDENTITY,
    });
  });

  it('lists every missing URL without values', () => {
    const env = { NEWGATE_RELAY_DATABASE_URL_TENANCY: 'mysql://secret-value@db' };
    const error = configError(() =>
      moduleDatabaseUrls(env, ['tenancy', 'identity'], 'NEWGATE_RELAY_DATABASE_URL'),
    );
    expect(error.issues.map((i) => i.key)).toEqual([
      'NEWGATE_RELAY_DATABASE_URL_TENANCY',
      'NEWGATE_RELAY_DATABASE_URL_IDENTITY',
    ]);
    expect(error.message).not.toContain('secret-value');
  });
});
