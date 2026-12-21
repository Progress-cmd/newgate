import { describe, expect, it } from 'vitest';
import { MAX_ATTEMPTS, retryDelaySeconds } from './worker.ts';

describe('retryDelaySeconds', () => {
  it('doubles from one minute up to one hour', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9].map(retryDelaySeconds).map((s) => s / 60)).toEqual([
      1, 2, 4, 8, 16, 32, 60, 60, 60,
    ]);
  });

  it('stays bounded for absurd attempt counts', () => {
    expect(retryDelaySeconds(10_000)).toBe(3600);
    expect(retryDelaySeconds(0)).toBe(60);
    expect(retryDelaySeconds(-3)).toBe(60);
  });

  it('buries at the 10th attempt', () => {
    expect(MAX_ATTEMPTS).toBe(10);
  });
});
