import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadWorkerConfig, SCAN_REQUIRED } from './config.ts';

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
        NEWGATE_RELAY_DATABASE_URL_EMAIL: url('email'),
        NEWGATE_WORKER_DATABASE_URL_DRIVE: 'postgres://ngw_drive:p@db/newgate',
        NEWGATE_CLAMD_URL: 'tcp://clamd:3310',
        ...S3,
      }),
    ).toEqual({
      modules: ['tenancy', 'identity', 'authz', 'drive', 'mail', 'email'],
      relayUrls: {
        tenancy: url('tenancy'),
        identity: url('identity'),
        authz: url('authz'),
        drive: url('drive'),
        mail: url('mail'),
        email: url('email'),
      },
      storage: {
        endpoint: 'http://seaweedfs:8333',
        region: 'us-east-1',
        bucket: 'newgate',
        accessKeyId: 'newgate',
        secretAccessKey: 'dev-s3-secret',
      },
      scan: {
        databaseUrl: 'postgres://ngw_drive:p@db/newgate',
        clamdUrl: 'tcp://clamd:3310',
        maxBytes: 1024 ** 3,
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

  it('accepts calendar and contacts, which have no table and no outbox (D-58)', () => {
    expect(
      loadWorkerConfig({
        NEWGATE_MODULES: 'identity,calendar,contacts',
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

  describe('analysis of the contents (D-89)', () => {
    const base = {
      NEWGATE_MODULES: 'drive',
      NEWGATE_RELAY_DATABASE_URL_DRIVE: 'postgres://ngr_drive:p@db/newgate',
      ...S3,
    };
    const scanEnv = {
      NEWGATE_WORKER_DATABASE_URL_DRIVE: 'postgres://ngw_drive:p@db/newgate',
      NEWGATE_CLAMD_URL: 'tcp://clamd:3310',
    };

    it('reads the scan role URL, the clamd address and the 1 GiB default', () => {
      expect(loadWorkerConfig({ ...base, ...scanEnv }).scan).toEqual({
        databaseUrl: 'postgres://ngw_drive:p@db/newgate',
        clamdUrl: 'tcp://clamd:3310',
        maxBytes: 1024 ** 3,
      });
    });

    it('reads NEWGATE_SCAN_MAX_BYTES, never above the StreamMaxLength of clamd (1 GiB)', () => {
      expect(
        loadWorkerConfig({ ...base, ...scanEnv, NEWGATE_SCAN_MAX_BYTES: '5000' }).scan?.maxBytes,
      ).toBe(5000);
      for (const bad of [String(1024 ** 3 + 1), '0', '-1', 'abc']) {
        expect(() =>
          loadWorkerConfig({ ...base, ...scanEnv, NEWGATE_SCAN_MAX_BYTES: bad }),
        ).toThrow(ConfigError);
      }
    });

    it('can be left off explicitly (contents stay pending, never clean)', () => {
      expect(loadWorkerConfig(base, { requireScan: false }).scan).toBeNull();
    });

    it.each([
      ['NEWGATE_CLAMD_URL', 'NEWGATE_WORKER_DATABASE_URL_DRIVE'],
      ['NEWGATE_WORKER_DATABASE_URL_DRIVE', 'NEWGATE_CLAMD_URL'],
    ])(
      'one variable without the other (%s alone) is refused, naming the missing one',
      (kept, missing) => {
        try {
          loadWorkerConfig(
            { ...base, [kept]: scanEnv[kept as keyof typeof scanEnv] },
            { requireScan: false },
          );
          throw new Error('ConfigError attendue');
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigError);
          expect((error as ConfigError).issues.map((i) => i.key)).toEqual([missing]);
        }
      },
    );

    it('refuses a malformed clamd address or role URL, without quoting them', () => {
      for (const env of [
        { ...scanEnv, NEWGATE_CLAMD_URL: 'http://clamd:3310' },
        { ...scanEnv, NEWGATE_CLAMD_URL: 'clamd' },
        { ...scanEnv, NEWGATE_WORKER_DATABASE_URL_DRIVE: 'mysql://x' },
      ]) {
        try {
          loadWorkerConfig({ ...base, ...env });
          throw new Error('ConfigError attendue');
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigError);
          expect(JSON.stringify((error as ConfigError).issues)).not.toContain('clamd:3310');
        }
      }
    });

    it('is not read without drive', () => {
      expect(
        loadWorkerConfig({
          NEWGATE_MODULES: 'identity',
          NEWGATE_RELAY_DATABASE_URL_IDENTITY: 'postgres://ngr_identity:p@db/newgate',
          ...scanEnv,
        }).scan,
      ).toBeNull();
    });

    it('when required, refuses to start without the clamd address or the role URL, naming the variable', () => {
      try {
        loadWorkerConfig(base, { requireScan: true });
        throw new Error('ConfigError attendue');
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).issues.map((i) => i.key).sort()).toEqual([
          'NEWGATE_CLAMD_URL',
          'NEWGATE_WORKER_DATABASE_URL_DRIVE',
        ]);
      }
      expect(loadWorkerConfig({ ...base, ...scanEnv }, { requireScan: true }).scan).not.toBeNull();
    });

    it('is required by default: every rendered stack gives clamd and the role URL (task 11)', () => {
      expect(SCAN_REQUIRED).toBe(true);
      try {
        loadWorkerConfig(base);
        throw new Error('ConfigError attendue');
      } catch (error) {
        expect(error).toBeInstanceOf(ConfigError);
        expect((error as ConfigError).issues.map((i) => i.key).sort()).toEqual([
          'NEWGATE_CLAMD_URL',
          'NEWGATE_WORKER_DATABASE_URL_DRIVE',
        ]);
      }
    });
  });
});
