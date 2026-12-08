import { ConfigError } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { loadDriveStorageConfig } from './config.ts';

const complete = {
  NEWGATE_S3_ENDPOINT: 'http://seaweedfs:8333',
  NEWGATE_S3_BUCKET: 'newgate',
  NEWGATE_S3_ACCESS_KEY_ID: 'newgate',
  NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-secret-qui-ne-doit-pas-fuir',
};

describe('loadDriveStorageConfig', () => {
  it('reads the S3 settings, with a default region', () => {
    expect(loadDriveStorageConfig(complete)).toEqual({
      endpoint: 'http://seaweedfs:8333',
      region: 'us-east-1',
      bucket: 'newgate',
      accessKeyId: 'newgate',
      secretAccessKey: 'dev-secret-qui-ne-doit-pas-fuir',
    });
  });

  it('names the missing or invalid keys without quoting any value', () => {
    try {
      loadDriveStorageConfig({
        NEWGATE_S3_ENDPOINT: 'pas une url dev-secret-qui-ne-doit-pas-fuir',
        NEWGATE_S3_SECRET_ACCESS_KEY: 'dev-secret-qui-ne-doit-pas-fuir',
      });
      throw new Error('ConfigError attendue');
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues;
      expect(issues.map((i) => i.key).sort()).toEqual([
        'NEWGATE_S3_ACCESS_KEY_ID',
        'NEWGATE_S3_BUCKET',
        'NEWGATE_S3_ENDPOINT',
      ]);
      expect(JSON.stringify(issues)).not.toContain('dev-secret');
      expect(String(error)).not.toContain('dev-secret');
    }
  });
});
