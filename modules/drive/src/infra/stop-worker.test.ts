// Arrêt d'un fil : de force seulement s'il ne répond plus (voir `stop-worker.ts`).
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopWorker } from './stop-worker.ts';
import { openZip } from './zip-reader.ts';
import { compressZip } from './zip-writer.ts';

// eslint-disable-next-line @typescript-eslint/unbound-method -- rappelée avec son fil
const original = Worker.prototype.postMessage;
const terminate = vi.spyOn(Worker.prototype, 'terminate');
afterEach(() => {
  terminate.mockClear();
});

const modifiedAt = new Date('2026-07-14T20:30:00Z');
async function* files(left: AbortSignal, count = Infinity) {
  for (let i = 0; i < count && !left.aborted; i++) {
    yield await Promise.resolve({
      path: `${String(i)}.txt`,
      modifiedAt,
      body: new Blob(['a']).stream(),
      size: 1,
    });
  }
}
/** Le fil est vraiment fini, et non oublié en route. */
const gone = async (started: Worker[]) => {
  await vi.waitFor(
    () => {
      expect(started.map((w) => w.threadId)).toEqual(started.map(() => -1));
    },
    { timeout: 4_000 },
  );
};

describe('stopWorker', () => {
  it('lets a thread that answers leave by itself', async () => {
    const worker = new Worker(new URL('./zip-writer-worker.ts', import.meta.url));
    await stopWorker(worker);
    expect(worker.threadId).toBe(-1);
    expect(terminate).not.toHaveBeenCalled();
  });

  it('ends a thread that no longer answers', async () => {
    const worker = new Worker('while(true){}', { eval: true });
    await Promise.all([stopWorker(worker, 200), stopWorker(worker, 200)]);
    expect(worker.threadId).toBe(-1);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it('accepts a thread already gone', async () => {
    const worker = new Worker('', { eval: true });
    await new Promise((resolve) => worker.once('exit', resolve));
    await stopWorker(worker);
    expect(terminate).not.toHaveBeenCalled();
  });
});

describe('ZIP threads', () => {
  it('are never killed while they answer, stopped or finished', async () => {
    const started: Worker[] = [];
    const post = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (
      this: Worker,
      ...args: Parameters<Worker['postMessage']>
    ) {
      if (!started.includes(this)) started.push(this);
      original.apply(this, args);
    });
    const reader = compressZip(files).getReader();
    await reader.read();
    await reader.cancel();

    const whole = compressZip((left) => files(left, 3));
    const bytes = new Uint8Array(await new Response(whole).arrayBuffer());
    const zip = await openZip({
      size: bytes.length,
      read: (start, length) => Promise.resolve(bytes.slice(start, start + length)),
    });
    await zip.read(0).cancel();
    await zip.close();

    expect(started).toHaveLength(3);
    await gone(started);
    expect(terminate).not.toHaveBeenCalled();
    post.mockRestore();
  });
});
