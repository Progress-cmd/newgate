import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.ts';
import { createI18n } from './i18n.ts';
import { problemMessage } from './problems.ts';
import {
  type ContentSender,
  type ContentTransport,
  createContentSender,
  createUploadQueue,
  type UploadApi,
} from './upload.ts';
import fr from '../locales/fr.json';

const ROOT = '01a25215-ba26-7e56-9b98-a8af7abc7001';

function fakeApi(existing: { name: string; sizeBytes: number }[] = []): UploadApi {
  let n = 0;
  return {
    ensureDriveFolders: vi.fn((_parent: string, paths: readonly string[]) =>
      Promise.resolve(Object.fromEntries(paths.map((p) => [p, `folder-${p}`]))),
    ),
    listDriveChildren: vi.fn(() =>
      Promise.resolve({
        items: existing.map((e) => ({ ...e, kind: 'file' as const })),
        next: null,
      }),
    ),
    startDriveUpload: vi.fn(() => {
      n += 1;
      return Promise.resolve({ uploadId: `upload-${String(n)}` });
    }),
  };
}

const fileOf = (name: string, size = 3) => new File(['x'.repeat(size)], name);

describe('upload queue', () => {
  it('runs at most 3 transfers at once', async () => {
    let running = 0;
    let peak = 0;
    const send = vi.fn(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
    });
    const queue = createUploadQueue({ api: fakeApi(), send, concurrency: 3 });
    await queue.add(
      ROOT,
      Array.from({ length: 8 }, (_, i) => ({ file: fileOf(`f${String(i)}`), dir: '' })),
    );
    expect(send).toHaveBeenCalledTimes(8);
    expect(peak).toBe(3);
    expect(queue.entries().every((e) => e.status === 'done')).toBe(true);
  });

  it('skips a file already present with the same name (case-insensitive) and size', async () => {
    const send = vi.fn(() => Promise.resolve());
    const queue = createUploadQueue({
      api: fakeApi([{ name: 'Déjà.txt', sizeBytes: 3 }]),
      send,
    });
    await queue.add(ROOT, [
      // « déjà.TXT » en NFD : même nom que « Déjà.txt » pour le serveur (NFC, sans casse).
      { file: fileOf('de\u0301ja\u0300.TXT'), dir: '' },
      { file: fileOf('D\u00e9j\u00e0.txt', 4), dir: '' },
      { file: fileOf('autre.txt'), dir: '' },
    ]);
    expect(queue.entries().map((e) => [e.name, e.status])).toEqual([
      ['d\u00e9j\u00e0.TXT', 'skipped'],
      ['D\u00e9j\u00e0.txt', 'done'],
      ['autre.txt', 'done'],
    ]);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('creates a large folder tree in batches the server accepts (≤ 500 paths, ≤ 512 KiB)', async () => {
    const api = fakeApi();
    const send = vi.fn(() => Promise.resolve());
    const queue = createUploadQueue({ api, send });
    const folders = Array.from({ length: 1200 }, (_, i) => `Photos/${String(i).padStart(4, '0')}`);
    const long = Array.from({ length: 300 }, (_, i) => `${'x'.repeat(4000)}/${String(i)}`);
    await queue.add(ROOT, [{ file: fileOf('c.txt'), dir: 'Photos/1199' }], [...folders, ...long]);
    const calls = vi.mocked(api.ensureDriveFolders).mock.calls;
    expect(calls.length).toBeGreaterThan(3);
    for (const [, paths] of calls) {
      expect(paths.length).toBeLessThanOrEqual(500);
      expect(JSON.stringify(paths).length).toBeLessThanOrEqual(512 * 1024);
    }
    expect(calls.flatMap(([, paths]) => paths)).toHaveLength(1500);
    expect(vi.mocked(api.startDriveUpload)).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: 'folder-Photos/1199' }),
    );
  });

  it('creates the folders first, empty ones included, then uploads into them', async () => {
    const api = fakeApi();
    const send = vi.fn(() => Promise.resolve());
    const queue = createUploadQueue({ api, send });
    await queue.add(ROOT, [{ file: fileOf('c.txt'), dir: 'A/B' }], ['A', 'A/B', 'A/Vide']);
    expect(api.ensureDriveFolders).toHaveBeenCalledWith(ROOT, ['A', 'A/B', 'A/Vide']);
    expect(api.startDriveUpload).toHaveBeenCalledWith({
      parentId: 'folder-A/B',
      name: 'c.txt',
      sizeBytes: 3,
    });
  });

  it('keeps the problem type of a refused file, translated for the user', async () => {
    const api = fakeApi();
    api.startDriveUpload = vi.fn(() =>
      Promise.reject(new ApiError(507, '/problems/quota-exceeded')),
    );
    const queue = createUploadQueue({ api, send: vi.fn(() => Promise.resolve()) });
    await queue.add(ROOT, [{ file: fileOf('gros.bin'), dir: '' }]);
    const [entry] = queue.entries();
    expect(entry?.status).toBe('error');
    const i18n = createI18n({ navigatorLanguages: ['fr-FR'] });
    expect(problemMessage(i18n.t, entry?.error)).toBe(fr.problems['quota-exceeded']);
  });
});

describe('upload queue: refusals with Retry-After (D-51)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a 429 after the Retry-After delay, and the file ends up uploaded', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const start = api.startDriveUpload;
    api.startDriveUpload = vi
      .fn<UploadApi['startDriveUpload']>()
      .mockRejectedValueOnce(new ApiError(429, '/problems/rate-limited', 1))
      .mockImplementation(start);
    const send = vi.fn(() => Promise.resolve());
    const queue = createUploadQueue({ api, send });
    const done = queue.add(ROOT, [{ file: fileOf('a.txt'), dir: '' }]);
    await vi.advanceTimersByTimeAsync(999);
    expect(api.startDriveUpload).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(api.startDriveUpload).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledOnce();
    expect(queue.entries()[0]?.status).toBe('done');
  });

  it('retries a refused transfer (503 with Retry-After) the same way', async () => {
    vi.useFakeTimers();
    const send = vi
      .fn<ContentSender>()
      .mockRejectedValueOnce(new ApiError(503, '/problems/unavailable', 5))
      .mockResolvedValue(undefined);
    const queue = createUploadQueue({ api: fakeApi(), send });
    const done = queue.add(ROOT, [{ file: fileOf('a.txt'), dir: '' }]);
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(send).toHaveBeenCalledTimes(2);
    expect(queue.entries()[0]?.status).toBe('done');
  });

  it('gives up at the 6th 429 and shows a translated error', async () => {
    vi.useFakeTimers();
    const send = vi.fn(() => Promise.reject(new ApiError(429, '/problems/too-many-transfers', 1)));
    const queue = createUploadQueue({ api: fakeApi(), send });
    const done = queue.add(ROOT, [{ file: fileOf('a.txt'), dir: '' }]);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(send).toHaveBeenCalledTimes(6);
    const [entry] = queue.entries();
    expect(entry?.status).toBe('error');
    const i18n = createI18n({ navigatorLanguages: ['fr-FR'] });
    expect(problemMessage(i18n.t, entry?.error)).toBe(fr.problems['too-many-transfers']);
  });

  it('does not retry a refusal without Retry-After (a too slow transfer)', async () => {
    const send = vi.fn(() => Promise.reject(new ApiError(408, '/problems/transfer-too-slow')));
    const queue = createUploadQueue({ api: fakeApi(), send });
    await queue.add(ROOT, [{ file: fileOf('a.txt'), dir: '' }]);
    expect(send).toHaveBeenCalledOnce();
    const i18n = createI18n({ navigatorLanguages: ['fr-FR'] });
    expect(problemMessage(i18n.t, queue.entries()[0]?.error)).toBe(
      fr.problems['transfer-too-slow'],
    );
  });

  it('retries the folder creation too', async () => {
    vi.useFakeTimers();
    const api = fakeApi();
    const ensure = api.ensureDriveFolders;
    api.ensureDriveFolders = vi
      .fn<UploadApi['ensureDriveFolders']>()
      .mockRejectedValueOnce(new ApiError(429, '/problems/rate-limited', 2))
      .mockImplementation(ensure);
    const queue = createUploadQueue({ api, send: vi.fn(() => Promise.resolve()) });
    const done = queue.add(ROOT, [{ file: fileOf('a.txt'), dir: 'd' }]);
    await vi.advanceTimersByTimeAsync(2000);
    await done;
    expect(api.ensureDriveFolders).toHaveBeenCalledTimes(2);
    expect(queue.entries()[0]?.status).toBe('done');
  });
});

describe('content sender', () => {
  const user = (token: string) => ({ accessToken: token, idToken: 'id', profile: { sub: 's' } });

  it('renews the token once on 401, then retries once', async () => {
    let current = user('old');
    const auth = {
      current: () => current,
      renew: vi.fn(() => {
        current = user('new');
        return Promise.resolve(current);
      }),
    };
    const transport = vi
      .fn<ContentTransport>()
      .mockResolvedValueOnce({ status: 401, type: '/problems/unauthenticated' })
      .mockResolvedValueOnce({ status: 201, type: '' });
    const send = createContentSender({ auth, transport });
    await send('u1', fileOf('a.txt'), () => undefined);
    expect(auth.renew).toHaveBeenCalledOnce();
    expect(transport.mock.calls.map((c) => c[2])).toEqual(['old', 'new']);
  });

  it('carries the Retry-After delay of a refused transfer (D-51)', async () => {
    const auth = { current: () => user('t'), renew: vi.fn(() => Promise.resolve(null)) };
    const transport = vi
      .fn<ContentTransport>()
      .mockResolvedValue({ status: 429, type: '/problems/too-many-transfers', retryAfter: 5 });
    const send = createContentSender({ auth, transport });
    await expect(send('u1', fileOf('a.txt'), () => undefined)).rejects.toMatchObject({
      status: 429,
      retryAfter: 5,
    });
  });

  it('gives up after a second 401, without renewing again', async () => {
    const auth = { current: () => user('t'), renew: vi.fn(() => Promise.resolve(user('t2'))) };
    const transport = vi.fn().mockResolvedValue({ status: 401, type: '/problems/unauthenticated' });
    const send = createContentSender({ auth, transport });
    await expect(send('u1', fileOf('a.txt'), () => undefined)).rejects.toBeInstanceOf(ApiError);
    expect(auth.renew).toHaveBeenCalledOnce();
    expect(transport).toHaveBeenCalledTimes(2);
  });
});
