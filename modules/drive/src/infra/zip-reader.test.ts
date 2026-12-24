// Lecture d'une archive non fiable dans un fil séparé (D-113) : fidèle aux outils courants, bornée, et sans danger
// pour le processus quand l'archive est faite pour nuire.
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import * as zipjs from '@zip.js/zip.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openZip, type ZipSource } from './zip-reader.ts';

const sourceOf = (bytes: Uint8Array): ZipSource => ({
  size: bytes.length,
  read: (start, length) => Promise.resolve(bytes.slice(start, start + length)),
});
const textOf = async (body: ReadableStream<Uint8Array>) => new Response(body).text();

async function written(
  files: Record<string, string | Uint8Array>,
  options: zipjs.ZipWriterConstructorOptions = {},
): Promise<Uint8Array> {
  const zip = new zipjs.ZipWriter(new zipjs.Uint8ArrayWriter(), {
    useWebWorkers: false,
    ...options,
  });
  for (const [name, content] of Object.entries(files)) {
    const bytes = typeof content === 'string' ? Buffer.from(content) : content;
    await zip.add(name, name.endsWith('/') ? undefined : new zipjs.Uint8ArrayReader(bytes), {
      directory: name.endsWith('/'),
    });
  }
  return zip.close();
}

interface Crafted {
  name: Buffer;
  data?: Buffer;
  /** Taille annoncée, si elle ment. */
  size?: number;
  method?: number;
}
/** Archive écrite octet par octet, pour ce qu'aucun outil n'accepte d'écrire. */
function crafted(entries: Crafted[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { name, data = Buffer.alloc(0), size = data.length, method = 0 } of entries) {
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    const line = Buffer.alloc(46);
    line.writeUInt32LE(0x02014b50, 0);
    line.writeUInt16LE(20, 6);
    line.writeUInt16LE(method, 10);
    line.writeUInt32LE(data.length, 20);
    line.writeUInt32LE(size, 24);
    line.writeUInt16LE(name.length, 28);
    line.writeUInt32LE(offset, 42);
    parts.push(local, name, data);
    central.push(line, name);
    offset += 30 + name.length + data.length;
  }
  const table = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(table.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, table, end]);
}

describe('openZip', () => {
  it('lists the entries and gives back each content', async () => {
    const zip = await openZip(
      sourceOf(await written({ 'été/': '', 'été/à lire.txt': 'bonjour', vide: '' })),
    );
    expect(zip.entries.map(({ path, kind, sizeBytes }) => [path, kind, sizeBytes])).toEqual([
      ['été/', 'folder', 0],
      ['été/à lire.txt', 'file', 7],
      ['vide', 'file', 0],
    ]);
    expect(await textOf(zip.read(1))).toBe('bonjour');
    expect(await textOf(zip.read(2))).toBe('');
    await zip.close();
  });

  it('gives back a content much larger than its buffers, at the pace of its reader', async () => {
    const big = Buffer.alloc(20 * 2 ** 20, 'newgate ');
    const zip = await openZip(sourceOf(await written({ big })));
    let bytes = 0;
    for await (const chunk of zip.read(0)) bytes += chunk.length;
    expect(bytes).toBe(big.length);
    await zip.close();
  });

  it.each([
    ['AES-256', {}],
    ['ZipCrypto', { zipCrypto: true }],
  ])('needs the right password (%s)', async (_, how) => {
    const bytes = await written({ 'secret.txt': 'un secret' }, { password: 'juste', ...how });
    await expect(openZip(sourceOf(bytes))).rejects.toMatchObject({ reason: 'password-required' });
    // ZipCrypto ne vérifie qu'un octet du mot de passe : un faux passe une fois sur 256, et la lecture échoue alors.
    const wrong = async () =>
      textOf((await openZip(sourceOf(bytes), { password: 'faux' })).read(0));
    await expect(wrong()).rejects.toMatchObject({
      reason:
        'zipCrypto' in how
          ? (expect.stringMatching(/wrong-password|broken/) as unknown)
          : 'wrong-password',
    });
    const zip = await openZip(sourceOf(bytes), { password: 'juste' });
    expect(await textOf(zip.read(0))).toBe('un secret');
    await zip.close();
  });

  it('fails a content that was altered, encrypted or not', async () => {
    for (const password of [undefined, 'juste']) {
      const bytes = await written(
        { a: 'x'.repeat(1_000) },
        { level: 0, ...(password === undefined ? {} : { password }) },
      );
      bytes[500] = (bytes[500] ?? 0) ^ 0xff;
      const zip = await openZip(sourceOf(bytes), password === undefined ? {} : { password });
      await expect(textOf(zip.read(0))).rejects.toMatchObject({ reason: 'broken' });
      await zip.close();
    }
  });

  it('stops a content that is larger than announced', async () => {
    const data = deflateRawSync(Buffer.alloc(5_000_000));
    const zip = await openZip(
      sourceOf(crafted([{ name: Buffer.from('bombe'), data, size: 10, method: 8 }])),
    );
    let bytes = 0;
    await expect(
      (async () => {
        for await (const chunk of zip.read(0)) bytes += chunk.length;
      })(),
    ).rejects.toMatchObject({ reason: 'broken' });
    expect(bytes).toBeLessThanOrEqual(10);
    await zip.close();
  });

  it('gives the paths as they are written, for the plan to judge', async () => {
    const names = ['../x', '/etc/passwd', 'a\\b', 'C:\\x'];
    const zip = await openZip(sourceOf(crafted(names.map((n) => ({ name: Buffer.from(n) })))));
    expect(zip.entries.map((e) => e.path)).toEqual(names);
    await zip.close();
  });

  it('reads the names of old Windows archives, and UTF-8 names that do not say so', async () => {
    const zip = await openZip(
      sourceOf(
        crafted([
          // « Été à Noël.txt » en page de code 850.
          { name: Buffer.from([0x90, 0x74, 0x82, 0x20, 0x85, 0x20, 0x4e, 0x6f, 0x89, 0x6c]) },
          { name: Buffer.from('À la mer') },
        ]),
      ),
    );
    expect(zip.entries.map((e) => e.path)).toEqual(['Été à Noël', 'À la mer']);
    await zip.close();
  });

  it('marks a method it cannot read', async () => {
    const zip = await openZip(
      sourceOf(crafted([{ name: Buffer.from('rare'), data: Buffer.from('x'), method: 98 }])),
    );
    expect(zip.entries[0]?.supported).toBe(false);
    await zip.close();
  });

  it.each([
    ['nothing', Buffer.alloc(0)],
    ['another format', Buffer.from('%PDF-1.7 rien à voir')],
  ])('refuses %s', async (_, bytes) => {
    await expect(openZip(sourceOf(bytes))).rejects.toMatchObject({ reason: 'broken' });
  });

  it('refuses a truncated archive', async () => {
    const bytes = await written({ a: 'x'.repeat(5_000) });
    await expect(openZip(sourceOf(bytes.slice(0, -40)))).rejects.toMatchObject({
      reason: 'broken',
    });
  });

  it('never reads a huge table of contents into memory', async () => {
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(1_000_000_000, 12);
    let longest = 0;
    const source: ZipSource = {
      size: 1_000_000_022,
      read: (start, length) => {
        longest = Math.max(longest, length);
        const bytes = new Uint8Array(length);
        for (let i = 0; i < 22; i += 1) {
          const at = 1_000_000_000 + i - start;
          if (at >= 0 && at < length) bytes[at] = end[i] ?? 0;
        }
        return Promise.resolve(bytes);
      },
    };
    await expect(openZip(source)).rejects.toMatchObject({ reason: 'broken' });
    expect(longest).toBeLessThanOrEqual(16 * 2 ** 20);
  });

  it('gives back the failure of its source, and stops', async () => {
    const down = new Error('stockage injoignable');
    await expect(openZip({ size: 100, read: () => Promise.reject(down) })).rejects.toBe(down);
  });

  it('stops at once when it is told to', async () => {
    const stop = new AbortController();
    const opening = openZip(
      { size: 100, read: () => new Promise(() => undefined) },
      { signal: stop.signal },
    );
    stop.abort();
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('gives up on a thread that no longer answers, and the process goes on', async () => {
    const bytes = await written({ a: 'x' });
    await expect(
      openZip(sourceOf(bytes), {
        stallMs: 300,
        // Un fil occupé pour toujours, comme par une archive qui le ferait boucler.
        workerUrl: new URL('data:text/javascript,while(true){}'),
      }),
    ).rejects.toMatchObject({ reason: 'broken' });
  });
});

describe('openZip, with real tools', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'newgate-unzip-'));
    await writeFile(join(dir, 'été.txt'), 'soleil');
  });
  afterEach(async () => {
    await rm(dir, { recursive: true });
  });

  it('reads an archive of Info-ZIP, links included', async () => {
    await symlink('/etc/passwd', join(dir, 'lien'));
    execFileSync('zip', ['-q', '-y', 'a.zip', 'été.txt', 'lien'], { cwd: dir });
    const zip = await openZip(sourceOf(await readFile(join(dir, 'a.zip'))));
    expect(zip.entries.map((e) => [e.path, e.kind])).toEqual([
      ['été.txt', 'file'],
      ['lien', 'other'],
    ]);
    expect(await textOf(zip.read(0))).toBe('soleil');
    await zip.close();
  });

  it.each([
    ['7-Zip, AES-256', '7z', ['a', '-tzip', '-mem=AES256', '-pjuste']],
    ['7-Zip, ZipCrypto', '7z', ['a', '-tzip', '-mem=ZipCrypto', '-pjuste']],
    ['Info-ZIP, ZipCrypto', 'zip', ['-q', '-P', 'juste']],
  ])('reads an encrypted archive of %s', async (_, tool, args) => {
    execFileSync(tool, [...args, 'a.zip', 'été.txt'], { cwd: dir, stdio: 'ignore' });
    const bytes = await readFile(join(dir, 'a.zip'));
    await expect(openZip(sourceOf(bytes))).rejects.toMatchObject({ reason: 'password-required' });
    const zip = await openZip(sourceOf(bytes), { password: 'juste' });
    expect(zip.entries.map((e) => e.path)).toEqual(['été.txt']);
    expect(await textOf(zip.read(0))).toBe('soleil');
    await zip.close();
  });

  it('reads a ZIP64 archive written as a stream by Python', async () => {
    const script = `
import zipfile
with zipfile.ZipFile('a.zip', 'w', zipfile.ZIP_DEFLATED) as z:
    with z.open('grand.txt', 'w', force_zip64=True) as f:
        f.write(b'soleil')
`;
    execFileSync('python3', ['-c', script], { cwd: dir });
    const zip = await openZip(sourceOf(await readFile(join(dir, 'a.zip'))));
    expect(await textOf(zip.read(0))).toBe('soleil');
    await zip.close();
  });
});
