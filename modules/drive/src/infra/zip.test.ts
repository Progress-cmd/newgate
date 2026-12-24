// Archive ZIP en flux : lisible par les outils courants, fidèle, et qui s'arrête avec son lecteur.
import { execFileSync } from 'node:child_process';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readZip } from '../../test/zip.ts';
import { type ZipInput, zipStream } from './zip.ts';

const at = new Date(2026, 4, 17, 10, 30, 0);
const bodyOf = (...chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
const text = (value: string) => {
  const bytes = Buffer.from(value);
  return { body: bodyOf(bytes), size: bytes.length };
};
const list = (...inputs: ZipInput[]) =>
  async function* () {
    for (const input of inputs) yield await Promise.resolve(input);
  };
const bytesOf = async (stream: ReadableStream<Uint8Array>) =>
  Buffer.from(await new Response(stream).arrayBuffer());

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'newgate-zip-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true });
});

describe('zipStream', () => {
  it('writes files, empty files and folders, with their date and UTF-8 names', async () => {
    const archive = await bytesOf(
      zipStream(
        list(
          { path: 'Été 日本', modifiedAt: at },
          { path: 'Été 日本/à lire.txt', modifiedAt: at, ...text('bonjour') },
          { path: 'vide.txt', modifiedAt: at, ...text('') },
        ),
      ),
    );
    const entries = readZip(archive);
    expect(entries.map((e) => [e.name, e.data.toString()])).toEqual([
      ['Été 日本/', ''],
      ['Été 日本/à lire.txt', 'bonjour'],
      ['vide.txt', ''],
    ]);
    // 17 mai 2026 au format MS-DOS.
    expect(entries[1]?.dosDate).toBe(((2026 - 1980) << 9) | (5 << 5) | 17);
    // Bit 11 : noms en UTF-8, sans quoi Windows lit « Ã‰tÃ© ».
    expect(archive.readUInt16LE(6) & 0x0800).toBe(0x0800);
  });

  it.each([
    ['Europe/Paris', '2026-12-31T23:30:10Z', [2027, 1, 1], [0, 30, 10]],
    ['Europe/Paris', '2026-07-14T22:00:00Z', [2026, 7, 15], [0, 0, 0]],
    ['America/New_York', '2026-01-01T03:04:06Z', [2025, 12, 31], [22, 4, 6]],
    // Inconnu ici (navigateur plus récent) : l'archive part quand même, à l'heure universelle.
    ['Mars/Olympus', '2026-07-14T22:00:00Z', [2026, 7, 14], [22, 0, 0]],
    ['', '2026-07-14T22:00:00Z', [2026, 7, 14], [22, 0, 0]],
  ])('writes the time read on a clock in %s', async (timeZone, instant, date, time) => {
    const input = { path: 'a.txt', modifiedAt: new Date(instant), ...text('a') };
    const [entry] = readZip(await bytesOf(zipStream(list(input), timeZone)));
    const { dosDate = 0, dosTime = 0 } = entry ?? {};
    expect([(dosDate >> 9) + 1980, (dosDate >> 5) & 15, dosDate & 31]).toEqual(date);
    expect([dosTime >> 11, (dosTime >> 5) & 63, (dosTime & 31) * 2]).toEqual(time);
  });

  it('opens with an ordinary tool, beyond 4 GiB', async () => {
    const gib = 2 ** 30;
    const size = 4 * gib + 5;
    const chunk = new Uint8Array(4 * 2 ** 20);
    let left = size;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunk.subarray(0, Math.min(left, chunk.length));
        left -= next.length;
        controller.enqueue(next);
        if (left === 0) controller.close();
      },
    });
    const path = join(dir, 'gros.zip');
    const out = await open(path, 'w');
    let offset = 0;
    try {
      const archive = zipStream(
        list(
          { path: 'gros.bin', modifiedAt: at, body, size },
          { path: 'après.txt', modifiedAt: at, ...text('toujours là') },
        ),
      );
      for await (const part of archive) {
        // Fichier creux : les zéros ne prennent pas de place sur le disque.
        if (part.length !== chunk.length) await out.write(part, 0, part.length, offset);
        offset += part.length;
      }
    } finally {
      await out.close();
    }
    expect(offset).toBeGreaterThan(size);
    expect(execFileSync('unzip', ['-t', path], { encoding: 'utf8' })).toContain('No errors');
    expect(execFileSync('unzip', ['-p', path, 'apr*'], { encoding: 'utf8' })).toBe('toujours là');
  });

  it.each([
    ['shorter', 3],
    ['longer', 20],
  ])(
    'fails when a content is %s than announced, rather than write a damaged file',
    async (_, n) => {
      const { body } = text('x'.repeat(n));
      await expect(
        bytesOf(zipStream(list({ path: 'a', modifiedAt: at, body, size: 10 }))),
      ).rejects.toThrow();
    },
  );

  it('stops reading the current content when its reader leaves', async () => {
    const cancel = vi.fn();
    const next = vi.fn();
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024));
      },
      cancel,
    });
    async function* inputs(): AsyncGenerator<ZipInput> {
      yield await Promise.resolve({ path: 'a', modifiedAt: at, body: endless, size: 2 ** 40 });
      next();
    }
    const reader = zipStream(inputs).getReader();
    for (let i = 0; i < 5; i += 1) await reader.read();
    await reader.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
  });

  it('cancels a content that arrives after its reader has left', async () => {
    const cancel = vi.fn();
    let deliver: (input: ZipInput) => void = () => undefined;
    const late = new Promise<ZipInput>((resolve) => {
      deliver = resolve;
    });
    const asked = vi.fn();
    async function* inputs(): AsyncGenerator<ZipInput> {
      asked();
      yield await late;
    }
    const reader = zipStream(inputs).getReader();
    const reading = reader.read();
    await vi.waitFor(() => {
      expect(asked).toHaveBeenCalledOnce();
    });
    const left = reader.cancel();
    deliver({ path: 'a', modifiedAt: at, body: new ReadableStream({ cancel }), size: 1 });
    await Promise.all([reading, left]);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('tells its source that the reader has left, even while it has nothing to write', async () => {
    let checks = 0;
    async function* refused(signal: AbortSignal): AsyncGenerator<ZipInput> {
      for (let i = 0; i < 300 && !signal.aborted; i += 1) {
        checks += 1;
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      yield* [];
    }
    const reader = zipStream(refused).getReader();
    const reading = reader.read();
    await vi.waitFor(() => {
      expect(checks).toBeGreaterThan(2);
    });
    await Promise.all([reading, reader.cancel()]);
    expect(checks).toBeLessThan(300);
  });

  it('passes on the failure of a source', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error('stockage coupé'));
      },
    });
    await expect(
      bytesOf(zipStream(list({ path: 'a', modifiedAt: at, body, size: 1 }))),
    ).rejects.toThrow('stockage coupé');
  });
});
