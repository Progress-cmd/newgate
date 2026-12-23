import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import { runBatch } from './run-batch.ts';

afterEach(() => {
  vi.useRealTimers();
});

const limited = (seconds: number) => new ApiError(429, '/problems/rate-limited', seconds);

describe('runBatch', () => {
  it('never runs more than 4 at once, and keeps the order of the items', async () => {
    let running = 0;
    let most = 0;
    const items = Array.from({ length: 11 }, (_, i) => i);
    const { done, failed } = await runBatch(items, async (i) => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 11 - i));
      running -= 1;
    });
    expect(most).toBe(4);
    expect(done).toEqual(items);
    expect(failed).toEqual([]);
  });

  it('goes on after a failure and reports it', async () => {
    const boom = new ApiError(409, '/problems/name-taken');
    const { done, failed } = await runBatch(['a', 'b', 'c'], (item) =>
      item === 'b' ? Promise.reject(boom) : Promise.resolve(),
    );
    expect(done).toEqual(['a', 'c']);
    expect(failed).toEqual([{ item: 'b', error: boom }]);
  });

  it('waits for Retry-After on 429, then tries once more', async () => {
    vi.useFakeTimers();
    const act = vi
      .fn<(item: string) => Promise<void>>()
      .mockRejectedValueOnce(limited(3))
      .mockResolvedValue(undefined);
    const batch = runBatch(['a'], act);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(act).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(act).toHaveBeenCalledTimes(2);
    expect((await batch).done).toEqual(['a']);
  });

  it('reports a second 429 instead of insisting', async () => {
    vi.useFakeTimers();
    const act = vi.fn<(item: string) => Promise<void>>().mockRejectedValue(limited(1));
    const batch = runBatch(['a'], act);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await batch).failed).toHaveLength(1);
    expect(act).toHaveBeenCalledTimes(2);
  });

  it('does not start new items while the server asks to wait', async () => {
    vi.useFakeTimers();
    const started: string[] = [];
    const seen = new Set<string>();
    const batch = runBatch(['a', 'b', 'c', 'd', 'e', 'f'], (item) => {
      started.push(item);
      if (item === 'a' && !seen.has(item)) {
        seen.add(item);
        return Promise.reject(limited(2));
      }
      return new Promise((resolve) => setTimeout(resolve, 100));
    });
    await vi.advanceTimersByTimeAsync(1_900);
    expect(started).toEqual(['a', 'b', 'c', 'd']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await batch).done).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });
});
