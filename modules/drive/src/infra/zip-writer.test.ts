// Écriture d'une archive compressée, chiffrée au besoin (D-113, D-114) : lisible par les outils courants.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ZipInput, ZipSizeMismatchError } from './zip.ts';
import { openZip } from './zip-reader.ts';
import { compressZip } from './zip-writer.ts';

const at = new Date('2026-07-14T20:30:00Z');
const file = (path: string, content: string | Uint8Array, size?: number): ZipInput => {
  const bytes = typeof content === 'string' ? Buffer.from(content) : content;
  return {
    path,
    modifiedAt: at,
    body: new Blob([new Uint8Array(bytes)]).stream(),
    size: size ?? bytes.length,
  };
};
const list = (...inputs: ZipInput[]) =>
  async function* () {
    for (const input of inputs) yield await Promise.resolve(input);
  };
const bytesOf = async (stream: ReadableStream<Uint8Array>) =>
  new Uint8Array(await new Response(stream).arrayBuffer());
const readBack = async (bytes: Uint8Array, password?: string) => {
  const zip = await openZip(
    { size: bytes.length, read: (s, l) => Promise.resolve(bytes.slice(s, s + l)) },
    password === undefined ? {} : { password },
  );
  const found: [string, string][] = [];
  for (const [i, e] of zip.entries.entries()) {
    found.push([e.path, e.kind === 'folder' ? '' : await new Response(zip.read(i)).text()]);
  }
  await zip.close();
  return found;
};

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'newgate-zipw-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true });
});

describe('compressZip', () => {
  const inputs = () =>
    list(
      { path: 'Été 日本', modifiedAt: at },
      file('Été 日本/à lire.txt', 'bonjour'),
      file('vide.txt', ''),
    );
  const expected = [
    ['Été 日本/', ''],
    ['Été 日本/à lire.txt', 'bonjour'],
    ['vide.txt', ''],
  ];

  it('writes files, empty files and folders that can be read back', async () => {
    expect(await readBack(await bytesOf(compressZip(inputs())))).toEqual(expected);
  });

  it('really compresses, except what already is', async () => {
    const plain = 'a'.repeat(1_000_000);
    expect((await bytesOf(compressZip(list(file('a.txt', plain))))).length).toBeLessThan(20_000);
    expect((await bytesOf(compressZip(list(file('a.jpg', plain))))).length).toBeGreaterThan(
      1_000_000,
    );
  });

  it('encrypts every content with AES-256, and never shows it', async () => {
    const bytes = await bytesOf(compressZip(inputs(), { password: 'un mot de passe' }));
    expect(Buffer.from(bytes).includes('bonjour')).toBe(false);
    // Champ 0x9901 : version 2 (sans empreinte du clair), « AE », force 3 (256 bits).
    expect(Buffer.from(bytes).includes(Buffer.from([1, 0x99, 7, 0, 2, 0, 0x41, 0x45, 3]))).toBe(
      true,
    );
    expect(await readBack(bytes, 'un mot de passe')).toEqual(expected);
    await expect(readBack(bytes)).rejects.toMatchObject({ reason: 'password-required' });
  });

  it('gives the hour of this time zone, like an archive that is downloaded', async () => {
    const bytes = Buffer.from(
      await bytesOf(compressZip(list(file('a', 'x')), { timeZone: 'Europe/Paris' })),
    );
    // 22 h 30 à Paris.
    expect(bytes.readUInt16LE(10)).toBe((22 << 11) | (30 << 5));
  });

  it('is read by unzip, and by 7z when it is encrypted', async () => {
    await writeFile(join(dir, 'a.zip'), await bytesOf(compressZip(inputs())));
    execFileSync('unzip', ['-q', 'a.zip', '-d', 'a'], { cwd: dir });
    expect(await readFile(join(dir, 'a/Été 日本/à lire.txt'), 'utf8')).toBe('bonjour');
    await writeFile(
      join(dir, 'b.zip'),
      await bytesOf(compressZip(inputs(), { password: 'clé é' })),
    );
    execFileSync('7z', ['x', '-pclé é', '-ob', 'b.zip'], { cwd: dir });
    expect(await readFile(join(dir, 'b/Été 日本/à lire.txt'), 'utf8')).toBe('bonjour');
  });

  it('carries a large content without holding it', async () => {
    const big = new Uint8Array(20 * 2 ** 20).fill(7);
    const bytes = await bytesOf(compressZip(list(file('a.bin', big)), { password: 'x' }));
    expect(bytes.length).toBeLessThan(200_000);
  });

  it('fails when a content is not as long as announced', async () => {
    for (const size of [3, 5]) {
      await expect(bytesOf(compressZip(list(file('a', 'abcd', size))))).rejects.toBeInstanceOf(
        ZipSizeMismatchError,
      );
    }
  });

  it('gives back the failure of its source', async () => {
    const down = new Error('stockage injoignable');
    const inputs = async function* () {
      yield await Promise.resolve(file('a', 'x'));
      throw down;
    };
    await expect(bytesOf(compressZip(inputs))).rejects.toBe(down);
  });

  it('stops reading its sources when it is told to', async () => {
    const stop = new AbortController();
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull: (c) => {
        c.enqueue(new Uint8Array(1_000));
      },
      cancel: () => {
        cancelled = true;
      },
    });
    const reader = compressZip(
      list({ path: 'a.jpg', modifiedAt: at, body: endless, size: 2 ** 40 }),
      { signal: stop.signal },
    ).getReader();
    await reader.read();
    stop.abort();
    await expect(
      (async () => {
        for (;;) if ((await reader.read()).done) return;
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' });
    await expect.poll(() => cancelled).toBe(true);
  });
});
