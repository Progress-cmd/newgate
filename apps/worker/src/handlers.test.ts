import { BLOBS_DISCARDED, type BlobStorage } from '@newgate/module-drive';
import { describe, expect, it } from 'vitest';
import { createHandlers } from './handlers.ts';

const storage: BlobStorage = {
  put: () => Promise.reject(new Error('inutilisé')),
  get: () => Promise.reject(new Error('inutilisé')),
  delete: () => Promise.resolve(),
  abortUploads: () => Promise.resolve(),
};

describe('createHandlers', () => {
  it('plugs the drive handlers when S3 storage is configured', () => {
    expect(createHandlers({ storage })[BLOBS_DISCARDED]).toHaveLength(1);
  });

  it('has no drive handler without storage', () => {
    expect(createHandlers({ storage: null })[BLOBS_DISCARDED]).toBeUndefined();
  });
});
