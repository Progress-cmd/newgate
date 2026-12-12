import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from './config.ts';

const S3 = {
  NEWGATE_S3_ENDPOINT: 'http://seaweedfs:8333',
  NEWGATE_S3_BUCKET: 'newgate',
  NEWGATE_S3_ACCESS_KEY_ID: 'newgate',
  NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-s3-secret',
};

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
        NEWGATE_RELAY_DATABASE_URL_DRIVE: url('drive'),
        NEWGATE_RELAY_DATABASE_URL_MAIL: url('mail'),
        ...S3,
      }),
    ).toEqual({
      modules: ['tenancy', 'identity', 'authz', 'drive', 'mail'],
      relayUrls: {
        tenancy: url('tenancy'),
        identity: url('identity'),
        authz: url('authz'),
        drive: url('drive'),
        mail: url('mail'),
      },
      storage: {
        endpoint: 'http://seaweedfs:8333',
        region: 'us-east-1',
        bucket: 'newgate',
        accessKeyId: 'newgate',
        secretAccessKey: 'dev-s3-secret',
      },
      pollMs: 1000,
      logLevel: 'info',
    });
  });

  it('requires the S3 settings when drive is enabled, without quoting them', () => {
    try {
      loadWorkerConfig({
        NEWGATE_MODULES: 'drive',
        NEWGATE_RELAY_DATABASE_URL_DRIVE: 'postgres://ngr_drive:p@db/newgate',
        NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-s3-secret',
      });
      throw new Error('ConfigError attendue');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues;
      expect(issues.map((i) => i.key)).toContain('NEWGATE_S3_ENDPOINT');
      expect(JSON.stringify(issues)).not.toContain('dev-s3-secret');
    }
  });

  it('needs no S3 settings without drive', () => {
    expect(
      loadWorkerConfig({
        NEWGATE_MODULES: 'identity',
        NEWGATE_RELAY_DATABASE_URL_IDENTITY: 'postgres://ngr_identity:p@db/newgate',
      }).storage,
    ).toBeNull();
  });

  it('accepts calendar, contacts and email, which have no table and no outbox (D-58)', () => {
    expect(
      loadWorkerConfig({
        NEWGATE_MODULES: 'identity,calendar,contacts,email',
        NEWGATE_RELAY_DATABASE_URL_IDENTITY: 'postgres://ngr_identity:p@db/newgate',
      }).modules,
    ).toEqual(['identity']);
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
