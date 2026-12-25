import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { blindSpots, craftZip, zip64Extra } from '../../test/crafted-zip.ts';
import { readThrough } from './zip-check.ts';

const LIMIT = 64 * 1024;
const text = Buffer.from('un contenu ordinaire, '.repeat(200));

/** Le même contenu, servi en morceaux de cette taille. */
const chunked = (bytes: Uint8Array, size: number): ReadableStream<Uint8Array> => {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) controller.close();
      else controller.enqueue(bytes.slice(at, (at += size)));
    },
  });
};
const check = (bytes: Uint8Array, opts: { chunk?: number; maxEntryBytes?: number } = {}) =>
  readThrough(chunked(bytes, opts.chunk ?? 65_536), {
    maxEntryBytes: opts.maxEntryBytes ?? LIMIT,
    maxTotalBytes: 100 * LIMIT,
  });

describe('readThrough (D-122)', () => {
  const ordinary: Record<string, Buffer> = {
    'compressé et stocké': craftZip([
      { name: 'a.txt', content: text },
      { name: 'b.txt', content: text, method: 0 },
      { name: 'dossier/', content: Buffer.alloc(0), method: 0 },
    ]),
    'descripteur après les données': craftZip([
      { content: text, descriptor: 32 },
      { name: 'b', content: text, descriptor: 32 },
    ]),
    'zip64 en flux': craftZip([
      {
        content: text,
        descriptor: 64,
        local: { packed: 0xffffffff, size: 0xffffffff, extra: zip64Extra(0, 0) },
      },
    ]),
    'fichier vide avec descripteur': craftZip([
      { content: Buffer.alloc(0), method: 0, descriptor: 32 },
    ]),
    commentaire: craftZip([{ content: text }], { comment: Buffer.from('un commentaire') }),
    imbriqué: craftZip([{ content: craftZip([{ content: text }]) }]),
    'archive vide': craftZip([]),
    'sans rapport avec un ZIP': text,
    'contenu vide': Buffer.alloc(0),
  };
  // Un octet à la fois : aucune coupure ne change le résultat.
  for (const chunk of [1, 7, 65_536]) {
    it(`reads ordinary contents to the end, by chunks of ${String(chunk)}`, async () => {
      for (const [name, bytes] of Object.entries(ordinary)) {
        expect(await check(bytes, { chunk }), name).toBeNull();
      }
    });
  }

  it('refuses everything the antivirus skips without saying so', async () => {
    for (const [name, bytes] of Object.entries(blindSpots(text, LIMIT))) {
      expect(await check(bytes), name).toBe('limits');
      expect(await check(bytes, { chunk: 5000 }), name).toBe('limits');
    }
  });

  it('refuses a table that does not tell what the archive holds', async () => {
    const entry = { content: text };
    const odd: Record<string, Buffer> = {
      'taille fausse': craftZip([{ ...entry, central: { size: 1 } }]),
      'méthode fausse': craftZip([{ ...entry, central: { method: 0 } }]),
      'empreinte fausse': craftZip([{ ...entry, central: { crc: 1 } }]),
      'entrée absente de la table': craftZip([entry], { count: 0 }),
      'octets cachés avant la table': craftZip([entry], { gap: Buffer.from('caché') }),
      'octets après la fin': craftZip([entry], { trailing: Buffer.from('caché') }),
      'contenu coupé': craftZip([entry]).subarray(0, 60),
      'données abîmées': craftZip([{ content: text, data: Buffer.alloc(50, 0xff) }]),
    };
    for (const [name, bytes] of Object.entries(odd)) {
      expect(await check(bytes), name).toBe('limits');
    }
  });

  it('says when an entry is encrypted', async () => {
    expect(await check(craftZip([{ content: text, flags: 1 }]))).toBe('encrypted');
    expect(await check(craftZip([{ content: text, central: { flags: 1 } }]))).toBe('limits');
  });

  it('stops at the total size, and at a deep nesting', async () => {
    const entry = { content: Buffer.alloc(LIMIT - 1) };
    const many = Array.from({ length: 101 }, (_, i) => ({ ...entry, name: String(i) }));
    expect(await check(craftZip(many))).toBe('limits');
    let nested = craftZip([{ content: text }]);
    for (let i = 0; i < 20; i += 1) nested = craftZip([{ content: nested, method: 0 }]);
    expect(await check(nested)).toBe('limits');
  });

  it('leaves a program that carries an archive to the antivirus', async () => {
    const installer = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100), craftZip([])]);
    expect(await check(installer)).toBeNull();
  });

  it('tells a storage failure from a bad archive', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(craftZip([{ content: text }]).subarray(0, 40));
      },
      pull(controller) {
        controller.error(new Error('stockage'));
      },
    });
    const limits = { maxEntryBytes: LIMIT, maxTotalBytes: LIMIT };
    await expect(readThrough(broken, limits)).rejects.toThrow('stockage');
  });

  it('reads the documents made by real software to the end', async () => {
    const dir = join(import.meta.dirname, '..', 'office', 'templates');
    const found = (await readdir(dir, { recursive: true })).filter((name) =>
      /\.(docx|xlsx|pptx|odt|ods|odp)$/.test(name),
    );
    expect(found.length).toBe(6);
    const unread: string[] = [];
    for (const name of found) {
      const reason = await check(await readFile(join(dir, name)), { maxEntryBytes: 2 ** 30 });
      if (reason !== null) unread.push(`${name} ${reason}`);
    }
    expect(unread).toEqual([]);
  });
});
