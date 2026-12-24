// Transferts de contenu (D-51) : nombre borné sur l'instance et par utilisateur, débit minimal.
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireTransfer,
  createCheckGate,
  createTransferGate,
  PREVIEW_CHECK_LIMITS,
  meteredDownload,
  minimumRate,
  PREVIEW_MAX_CONCURRENT_PER_USER,
  TransferTooSlowError,
} from './transfers.ts';

describe('transfer gate', () => {
  it('admits up to the per-user limit, then answers user-busy', () => {
    const gate = createTransferGate({ global: 10, perUser: 2 });
    expect(typeof gate.acquire('alice')).toBe('function');
    expect(typeof gate.acquire('alice')).toBe('function');
    expect(gate.acquire('alice')).toBe('user-busy');
    expect(typeof gate.acquire('bob')).toBe('function');
  });

  it('answers busy past the global limit, whoever asks', () => {
    const gate = createTransferGate({ global: 2, perUser: 2 });
    gate.acquire('alice');
    gate.acquire('bob');
    expect(gate.acquire('carol')).toBe('busy');
  });

  it('frees a slot on release, once only', () => {
    const gate = createTransferGate({ global: 1, perUser: 1 });
    const release = gate.acquire('alice');
    if (typeof release !== 'function') throw new Error('refusé');
    release();
    release();
    const again = gate.acquire('bob');
    expect(typeof again).toBe('function');
    expect(gate.acquire('carol')).toBe('busy');
  });
});

describe('editor transfers', () => {
  it('are not refused because the same user is uploading, and have their own limit', () => {
    const gate = createTransferGate({ global: 5, perUser: 2 });
    gate.acquire('alice');
    gate.acquire('alice');
    expect(gate.acquire('alice')).toBe('user-busy');
    expect(typeof gate.acquire('alice', 'editor')).toBe('function');
    expect(typeof gate.acquire('alice', 'editor')).toBe('function');
    expect(gate.acquire('alice', 'editor')).toBe('user-busy');
    // Dans le total de l'instance, comme les autres.
    gate.acquire('bob');
    expect(gate.acquire('carol', 'editor')).toBe('busy');
  });
});

describe('archive transfers', () => {
  it('admit one archive at a time per user, apart from their other transfers', () => {
    const gate = createTransferGate({ global: 3, perUser: 8 });
    const release = gate.acquire('alice', 'archive');
    expect(gate.acquire('alice', 'archive')).toBe('user-busy');
    expect(typeof gate.acquire('alice')).toBe('function');
    expect(typeof gate.acquire('bob', 'archive')).toBe('function');
    if (typeof release !== 'function') throw new Error('refusé');
    release();
    expect(typeof gate.acquire('alice', 'archive')).toBe('function');
    // Les archives comptent dans le total de l'instance.
    expect(gate.acquire('carol', 'archive')).toBe('busy');
  });

  it('say that an archive is already on its way, not that there are too many transfers', () => {
    const gate = createTransferGate({ global: 4, perUser: 8 });
    acquireTransfer(gate, 'alice', 'archive');
    expect(() => acquireTransfer(gate, 'alice', 'archive')).toThrow(
      expect.objectContaining({ status: 429, slug: 'archive-in-progress' }) as Error,
    );
  });
});

describe('preview transfers', () => {
  it('have their own per-user limit of 16, apart from the 8 of ordinary transfers', () => {
    expect(PREVIEW_MAX_CONCURRENT_PER_USER).toBe(16);
    const gate = createTransferGate({ global: 64, perUser: 8 });
    const take = (kind: 'transfer' | 'preview', n: number) =>
      Array.from({ length: n }, () => gate.acquire('alice', kind));
    expect(take('preview', 16).every((slot) => typeof slot === 'function')).toBe(true);
    expect(gate.acquire('alice', 'preview')).toBe('user-busy');
    expect(take('transfer', 8).every((slot) => typeof slot === 'function')).toBe(true);
    expect(gate.acquire('alice')).toBe('user-busy');
  });

  it('count within the global limit of the instance, and free their own slot', () => {
    const gate = createTransferGate({ global: 2, perUser: 1, previewPerUser: 1 });
    const release = gate.acquire('alice', 'preview');
    expect(typeof gate.acquire('bob')).toBe('function');
    expect(gate.acquire('carol', 'preview')).toBe('busy');
    if (typeof release !== 'function') throw new Error('refusé');
    release();
    expect(typeof gate.acquire('alice', 'preview')).toBe('function');
  });
});

describe('check gate', () => {
  /** Une vérification qu'on termine à la main. */
  function pending() {
    let finish = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    const state = { started: false, finish };
    const check = async () => {
      state.started = true;
      await done;
    };
    return { state, check };
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it('runs 3 checks at once, below the pool of 5, the others waiting in order', async () => {
    expect(PREVIEW_CHECK_LIMITS).toEqual({ perKey: 16, atOnce: 3, pending: 64, maxWaitMs: 5000 });
    const run = createCheckGate(PREVIEW_CHECK_LIMITS);
    const all = Array.from({ length: 5 }, pending);
    const done = all.map((p) => run('a', p.check));
    await tick();
    expect(all.map((p) => p.state.started)).toEqual([true, true, true, false, false]);
    all[1]?.state.finish();
    await tick();
    expect(all.map((p) => p.state.started)).toEqual([true, true, true, true, false]);
    for (const p of all) p.state.finish();
    await Promise.all(done);
  });

  it('refuses a key past its bound (429) and everyone past the total (503)', async () => {
    const run = createCheckGate({ perKey: 2, atOnce: 1, pending: 3, maxWaitMs: 60_000 });
    const [first, second, third] = [pending(), pending(), pending()];
    const done = [run('a', first.check), run('a', second.check)];
    await expect(run('a', third.check)).rejects.toMatchObject({ status: 429 });
    done.push(run('b', third.check));
    await expect(run('c', pending().check)).rejects.toMatchObject({ status: 503 });
    for (const p of [first, second, third]) p.state.finish();
    await Promise.all(done);
    await expect(run('a', () => Promise.resolve(1))).resolves.toBe(1);
  });

  it('gives its place back when a check fails', async () => {
    const run = createCheckGate({ perKey: 1, atOnce: 1, pending: 1, maxWaitMs: 60_000 });
    await expect(run('a', () => Promise.reject(new Error('base')))).rejects.toThrow('base');
    await expect(run('a', () => Promise.resolve(1))).resolves.toBe(1);
  });

  it('bounds the wait to 5 s: 503 with Retry-After, and the place is given back', async () => {
    vi.useFakeTimers();
    try {
      const run = createCheckGate({ perKey: 2, atOnce: 1, pending: 2, maxWaitMs: 5000 });
      const [first, late] = [pending(), pending()];
      const running = run('a', first.check);
      let refusal: unknown;
      const waiting = run('a', late.check).catch((error: unknown) => (refusal = error));
      await vi.advanceTimersByTimeAsync(4999);
      expect(refusal).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(refusal).toMatchObject({ status: 503, headers: { 'retry-after': '5' } });
      await waiting;
      // La place est rendue : une autre entre, et passera après la première.
      const next = pending();
      const queued = run('a', next.check);
      first.state.finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(late.state.started).toBe(false);
      expect(next.state.started).toBe(true);
      next.state.finish();
      await Promise.all([running, queued]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('minimum rate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cuts a transfer that sends less than the minimum over a window', async () => {
    const source = new PassThrough();
    const meter = minimumRate({ bytes: 1024, windowMs: 60_000 });
    const sink = new PassThrough();
    sink.resume();
    const done = pipeline(source, meter, sink);
    const cut = expect(done).rejects.toBeInstanceOf(TransferTooSlowError);
    source.write(Buffer.alloc(100));
    await vi.advanceTimersByTimeAsync(60_000);
    await cut;
    expect(meter.tooSlow).toBe(true);
  });

  it('lets a slow transfer through while it stays above the minimum', async () => {
    const source = new PassThrough();
    const meter = minimumRate({ bytes: 1024, windowMs: 60_000 });
    const chunks: Buffer[] = [];
    const sink = new PassThrough();
    sink.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = pipeline(source, meter, sink);
    for (let i = 0; i < 3; i += 1) {
      source.write(Buffer.alloc(2048));
      await vi.advanceTimersByTimeAsync(59_000);
    }
    source.end();
    await done;
    expect(meter.tooSlow).toBe(false);
    expect(Buffer.concat(chunks).length).toBe(3 * 2048);
  });

  it('stops watching once the transfer ends', async () => {
    const meter = minimumRate({ bytes: 1024, windowMs: 60_000 });
    const sink = new PassThrough();
    sink.resume();
    await pipeline(Readable.from([Buffer.alloc(10)]), meter, sink);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(meter.tooSlow).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('metered download', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('cuts a reader that stops consuming, and destroys the source', async () => {
    const source = new Readable({
      read() {
        this.push(Buffer.alloc(16 * 1024));
      },
    });
    const body = meteredDownload(source, { bytes: 1024 * 1024, windowMs: 1000 });
    const failed = new Promise((resolve) => body.once('error', resolve));
    body.once('readable', () => undefined); // lit un peu, puis plus rien
    await vi.advanceTimersByTimeAsync(1000);
    expect(await failed).toBeInstanceOf(TransferTooSlowError);
    expect(source.destroyed).toBe(true);
  });

  it('passes the whole content to a reader that keeps up', async () => {
    const body = meteredDownload(Readable.from([Buffer.from('abc'), Buffer.from('def')]), {
      bytes: 1,
      windowMs: 1000,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('abcdef');
  });

  it('waits for a slow source as long as its reader has nothing left to read', async () => {
    const source = new PassThrough();
    const body = meteredDownload(source, { bytes: 1024, windowMs: 1000 });
    const chunks: Buffer[] = [];
    body.on('data', (chunk: Buffer) => chunks.push(chunk));
    await vi.advanceTimersByTimeAsync(5000);
    expect(body.destroyed).toBe(false);
    source.end('enfin');
    await vi.advanceTimersByTimeAsync(0);
    expect(Buffer.concat(chunks).toString()).toBe('enfin');
  });

  it('destroys the source when the reader goes away', async () => {
    const source = new PassThrough();
    const body = meteredDownload(source, { bytes: 1, windowMs: 1000 });
    body.destroy();
    await vi.advanceTimersByTimeAsync(0);
    expect(source.destroyed).toBe(true);
  });
});
