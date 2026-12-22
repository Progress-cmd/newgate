import { SCAN_EVENT_TYPES } from '@newgate/module-drive';
import { type ClaimFilter, createLogger, type OutboxRelay } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { smokeWorker } from './smoke-worker.ts';

describe('the stack check worker', () => {
  it('never claims the scan events, so it does not acknowledge a drive.blob.stored left in the outbox', async () => {
    const filters: (ClaimFilter | undefined)[] = [];
    const relay = {
      claim: (_limit: number, _lease: number, filter?: ClaimFilter) => {
        filters.push(filter);
        return Promise.resolve([]);
      },
    } as unknown as OutboxRelay;
    const worker = smokeWorker(
      [{ module: 'drive', relay }],
      createLogger({ name: 'test', level: 'silent' }),
    );
    await worker.runOnce();
    expect(filters).toEqual([{ excludeTypes: SCAN_EVENT_TYPES }]);
    expect(SCAN_EVENT_TYPES).toContain('drive.blob.stored');
  });
});
