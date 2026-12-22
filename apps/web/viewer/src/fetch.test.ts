import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentFetch, MAX_RETRIES } from './fetch.ts';

const status = (code: number, headers: Record<string, string> = {}) =>
  new Response(null, { status: code, headers });

describe('contentFetch', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function make(...answers: (Response | Error)[]) {
    const queue = [...answers];
    const inner = vi.fn<typeof fetch>(() => {
      const next = queue.length > 1 ? queue.shift() : queue[0];
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next as Response);
    });
    const onFailure = vi.fn();
    return { inner, onFailure, get: contentFetch({ fetch: inner, onFailure }) };
  }

  it('calls fetch as a plain function: a browser refuses any other `this`', async () => {
    const seen: unknown[] = [];
    const inner = function (this: unknown) {
      seen.push(this);
      return Promise.resolve(status(200));
    } as typeof fetch;
    const get = contentFetch({ fetch: inner, onFailure: vi.fn() });
    await get('/d');
    await get('/v/assets/x');
    expect(seen).toEqual([undefined, undefined]);
  });

  it('retries 429 and 503 after Retry-After, with the same request', async () => {
    const { inner, onFailure, get } = make(
      status(429, { 'retry-after': '2' }),
      status(503, { 'retry-after': '3' }),
      status(206),
    );
    const init = { headers: { Authorization: 'Ticket x', Range: 'bytes=0-1' } };
    const done = get('/d', init);
    await vi.advanceTimersByTimeAsync(1999);
    expect(inner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await done).status).toBe(206);
    expect(inner.mock.calls).toEqual([
      ['/d', init],
      ['/d', init],
      ['/d', init],
    ]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('gives up after a bounded number of retries, and says load', async () => {
    const { inner, onFailure, get } = make(status(429, { 'retry-after': '2' }));
    const done = get('/d');
    await vi.advanceTimersByTimeAsync(MAX_RETRIES * 2500);
    expect((await done).status).toBe(429);
    expect(MAX_RETRIES).toBe(4);
    expect(inner).toHaveBeenCalledTimes(MAX_RETRIES + 1);
    expect(onFailure.mock.calls).toEqual([['load']]);
  });

  it('waits the whole window of the limiter, one minute, spread by up to a quarter', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const { inner, get } = make(status(429, { 'retry-after': '60' }), status(200));
    const done = get('/d');
    await vi.advanceTimersByTimeAsync(74_000);
    expect(inner).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await done).status).toBe(200);
    random.mockRestore();
  });

  it('fails at once when asked to wait longer: an earlier retry would be refused', async () => {
    const { inner, onFailure, get } = make(status(429, { 'retry-after': '61' }));
    expect((await get('/d')).status).toBe(429);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls).toEqual([['load']]);
  });

  it('retries a network error: a 429 of the global limiter may carry no CORS header', async () => {
    const { onFailure, get } = make(new TypeError('Failed to fetch'), status(200));
    const done = get('/d');
    await vi.advanceTimersByTimeAsync(5000);
    expect((await done).status).toBe(200);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('says load when the network never answers', async () => {
    const { onFailure, get } = make(new TypeError('Failed to fetch'));
    const done = expect(get('/d')).rejects.toThrow('Failed to fetch');
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(onFailure.mock.calls).toEqual([['load']]);
  });

  it.each([
    [404, 'expired'],
    [500, 'load'],
    [416, 'load'],
  ])('does not retry %i, and says %s', async (code, failure) => {
    const { inner, onFailure, get } = make(status(code));
    expect((await get('/d')).status).toBe(code);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls).toEqual([[failure]]);
  });

  it('stops, and says nothing, when the request is aborted while waiting', async () => {
    const { inner, onFailure, get } = make(status(429));
    const abort = new AbortController();
    const done = expect(get('/d', { signal: abort.signal })).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10);
    abort.abort();
    await done;
    expect(inner).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('leaves the other requests alone', async () => {
    const { inner, onFailure, get } = make(status(404));
    await get('/v/assets/cmaps/x.bcmap');
    await get(new URL('/d/other', location.href));
    expect(inner).toHaveBeenCalledTimes(2);
    expect(onFailure).not.toHaveBeenCalled();
  });
});
