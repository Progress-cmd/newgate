import { describe, expect, it } from 'vitest';
import { createPerAccount } from './per-account.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('createPerAccount', () => {
  it('runs at most N tasks of the same account at once, in order', async () => {
    const limit = createPerAccount(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        limit.run('a', async () => {
          active += 1;
          peak = Math.max(peak, active);
          await tick();
          order.push(i);
          active -= 1;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('does not make one account wait for another', async () => {
    const limit = createPerAccount(1);
    let release: () => void = () => undefined;
    const blocked = limit.run('a', () => new Promise<void>((resolve) => (release = resolve)));
    await expect(limit.run('b', () => Promise.resolve('b'))).resolves.toBe('b');
    release();
    await blocked;
  });

  it('frees the slot when a task fails, and forgets idle accounts', async () => {
    const limit = createPerAccount(1);
    await expect(limit.run('a', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(limit.run('a', () => Promise.resolve(1))).resolves.toBe(1);
    expect(limit.size()).toBe(0);
  });

  it('shares one flight between concurrent callers of the same key', async () => {
    const limit = createPerAccount(4);
    let calls = 0;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        limit.once('a', async () => {
          calls += 1;
          await tick();
          return 'done';
        }),
      ),
    );
    expect(results).toEqual(['done', 'done', 'done', 'done', 'done']);
    expect(calls).toBe(1);
    await expect(limit.once('a', () => Promise.resolve('again'))).resolves.toBe('again');
  });
});
