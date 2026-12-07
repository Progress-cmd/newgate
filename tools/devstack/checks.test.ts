import { describe, expect, it } from 'vitest';
import { runChecks } from './checks.ts';

describe('runChecks', () => {
  it('reports a passing check as ok', async () => {
    expect(await runChecks([{ name: 'a', run: () => Promise.resolve() }])).toEqual([
      { name: 'a', ok: true },
    ]);
  });

  it('reports a failing check with its message', async () => {
    expect(await runChecks([{ name: 'b', run: () => Promise.reject(new Error('boom')) }])).toEqual([
      { name: 'b', ok: false, error: 'boom' },
    ]);
  });

  it('keeps running checks after a failure, in order', async () => {
    const ran: string[] = [];
    const results = await runChecks([
      {
        name: 'first',
        run: () => {
          ran.push('first');
          return Promise.reject(new Error('down'));
        },
      },
      {
        name: 'second',
        run: () => {
          ran.push('second');
          return Promise.resolve();
        },
      },
    ]);
    expect(ran).toEqual(['first', 'second']);
    expect(results.map((r) => r.ok)).toEqual([false, true]);
  });

  it('describes non-Error rejections', async () => {
    // Cas volontaire : une bibliothèque tierce peut rejeter avec autre chose qu'une Error.
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    expect(await runChecks([{ name: 'c', run: () => Promise.reject('raw') }])).toEqual([
      { name: 'c', ok: false, error: 'raw' },
    ]);
  });
});
