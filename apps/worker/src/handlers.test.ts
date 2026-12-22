import { BLOB_RESCAN, BLOB_STORED, BLOBS_DISCARDED, type BlobStorage } from '@newgate/module-drive';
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

  it('adds the scan handlers when the analysis is configured, next to the discard handler', () => {
    const scan = {
      [BLOB_STORED]: [() => Promise.resolve()],
      [BLOB_RESCAN]: [() => Promise.resolve()],
    };
    const handlers = createHandlers({ storage, scan });
    expect(handlers[BLOB_STORED]).toHaveLength(1);
    expect(handlers[BLOB_RESCAN]).toHaveLength(1);
    expect(handlers[BLOBS_DISCARDED]).toHaveLength(1);
  });

  it('has no scan handler without analysis: scan events are left to wait, not acknowledged', () => {
    const handlers = createHandlers({ storage, scan: null });
    expect(handlers[BLOB_STORED]).toBeUndefined();
    expect(handlers[BLOB_RESCAN]).toBeUndefined();
  });
});
