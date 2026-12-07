import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from './config.ts';

describe('loadWorkerConfig', () => {
  it('requires a relay URL per module', () => {
    try {
      loadWorkerConfig({
        NEWGATE_MODULES: 'tenancy,authz',
        NEWGATE_RELAY_DATABASE_URL_TENANCY: 'postgres://ngr_tenancy:p@db/newgate',
      });
      throw new Error('ConfigError attendue');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues.map((i) => i.key)).toEqual([
        'NEWGATE_RELAY_DATABASE_URL_AUTHZ',
      ]);
    }
  });

  it('applies defaults', () => {
    const url = (m: string) => `postgres://ngr_${m}:p@db/newgate`;
    expect(
      loadWorkerConfig({
        NEWGATE_RELAY_DATABASE_URL_TENANCY: url('tenancy'),
        NEWGATE_RELAY_DATABASE_URL_IDENTITY: url('identity'),
        NEWGATE_RELAY_DATABASE_URL_AUTHZ: url('authz'),
      }),
    ).toEqual({
      modules: ['tenancy', 'identity', 'authz'],
      relayUrls: { tenancy: url('tenancy'), identity: url('identity'), authz: url('authz') },
      pollMs: 1000,
      logLevel: 'info',
    });
  });

  it('does not require module dependencies', () => {
    expect(
      loadWorkerConfig({
        NEWGATE_MODULES: 'identity',
        NEWGATE_RELAY_DATABASE_URL_IDENTITY: 'postgres://ngr_identity:p@db/newgate',
      }).modules,
    ).toEqual(['identity']);
  });
});
