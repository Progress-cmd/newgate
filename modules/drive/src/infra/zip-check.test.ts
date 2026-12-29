import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  blindSpots,
  type CraftedEntry,
  craftZip,
  zip64End,
  zip64Extra,
  zip64Values,
} from '../../test/crafted-zip.ts';
import {
  attribute,
  craftGzip,
  misread,
  craftTar,
  type CraftedTarEntry,
  mistaken,
} from '../../test/crafted-tar.ts';
import { createZipFinder, type Fragment, readAgain } from './zip-check.ts';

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
interface CheckOptions {
  chunk?: number;
  maxEntryBytes?: number;
  /** Par défaut, tout est dit sain. Null : personne pour analyser. */
  onFragment?: ((fragment: Fragment) => Promise<boolean>) | null;
  onOpen?: (bytes: number) => void;
}
const marksOf = (bytes: Uint8Array, chunk = 65_536) => {
  const finder = createZipFinder();
  for (let at = 0; at < bytes.length; at += chunk) finder.push(bytes.subarray(at, at + chunk));
  return finder.marks();
};
const check = (bytes: Uint8Array, opts: CheckOptions = {}) =>
  readAgain(
    {
      head: bytes.subarray(0, 520),
      size: bytes.length,
      marks: marksOf(bytes, opts.chunk),
      open: ({ start, end }) => {
        opts.onOpen?.(end - start + 1);
        return Promise.resolve(chunked(bytes.subarray(start, end + 1), opts.chunk ?? 65_536));
      },
    },
    { maxEntryBytes: opts.maxEntryBytes ?? LIMIT, maxTotalBytes: 100 * LIMIT },
    opts.onFragment === null
      ? {}
      : { onFragment: opts.onFragment ?? (() => Promise.resolve(true)) },
  );

/** Ce que l'antivirus doit lire à part, avec le verdict. */
const fragments = async (bytes: Buffer) => {
  const kept: string[] = [];
  const reason = await check(bytes, {
    onFragment: async (fragment) => {
      const parts: Uint8Array[] = [];
      for await (const part of await fragment.open()) parts.push(part);
      const content = Buffer.concat(parts);
      expect(content.length).toBe(fragment.size);
      kept.push(content.toString('latin1'));
      return true;
    },
  });
  return { reason, kept };
};

describe('readAgain (D-122)', () => {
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

  it('reads an archive hung on the end of something else', async () => {
    const zip = craftZip([{ content: text }]);
    const program = Buffer.from('MZ programme');
    expect(await check(Buffer.concat([program, zip, Buffer.alloc(1024)]))).toBeNull();
    expect(await check(Buffer.concat([program, zip]))).toBeNull();
    expect(await check(Buffer.concat([program, zip, zip]))).toBeNull();
    expect(await check(Buffer.concat([Buffer.alloc(300), zip]))).toBeNull();
    // Personne pour en faire analyser les entrées : refusé.
    expect(await check(Buffer.concat([program, zip]), { onFragment: null })).toBe('limits');
    // À l'intérieur d'un ZIP, on ne peut pas revenir la lire.
    expect(await check(craftZip([{ content: Buffer.concat([program, zip]) }]))).toBe('limits');
    // Même si la place annoncée de sa table est fausse, ou si les fins sont trop nombreuses pour être regardées.
    const lying = craftZip([{ content: text }], { tableBytes: 7 });
    expect(await check(craftZip([{ content: Buffer.concat([program, lying]) }]))).toBe('limits');
    const end = Buffer.concat([Buffer.from('PK\u0005\u0006'), Buffer.alloc(18, 255)]);
    const ends = (count: number) =>
      craftZip([{ content: Buffer.concat([program, ...Array<Buffer>(count).fill(end)]) }]);
    expect(await check(ends(64))).toBeNull();
    expect(await check(ends(65))).toBe('limits');
    // La signature seule, au hasard d'une photo ou d'une vidéo, ne compte pas.
    const photo = Buffer.concat([
      Buffer.alloc(500, 7),
      Buffer.from('PK\u0005\u0006'),
      Buffer.alloc(90, 7),
    ]);
    expect(await check(photo)).toBeNull();
  });

  it('refuses an archive that the antivirus takes for something else', async () => {
    // Il regarde d'abord des signatures à place fixe : un nom d'entrée peut les porter.
    for (const [at, sign] of [
      [257, 'ustar'],
      [512, 'EFI PART'],
    ] as const) {
      const zip = craftZip([{ name: 'n'.repeat(at - 30) + sign, content: text }]);
      expect([sign, await check(zip)]).toEqual([sign, 'limits']);
      expect([sign, await check(craftZip([{ content: zip }]))]).toEqual([sign, 'limits']);
      expect(
        await check(craftZip([{ name: `${'n'.repeat(at - 29)}${sign}`, content: text }])),
      ).toBeNull();
    }
  });

  it('refuses an end that some software would find elsewhere', async () => {
    const entry = { content: text };
    const hidden = Buffer.alloc(20);
    hidden.writeUInt32LE(0x07064b50, 0);
    expect(await check(craftZip([{ ...entry, central: { extra: hidden } }]))).toBe('limits');
    expect(await check(craftZip([entry], { comment: Buffer.from('a PK\u0005\u0006 b') }))).toBe(
      'limits',
    );
  });

  it('finds the end of a stored content whose sizes come after it', async () => {
    const lure = Buffer.concat([text, Buffer.from('PK\u0007\u0008'), text]);
    const zip = craftZip([
      { content: lure, method: 0, descriptor: 32 },
      { name: 'b', content: text, method: 0, descriptor: 32 },
    ]);
    for (const chunk of [1, 13, 65_536]) expect(await check(zip, { chunk })).toBeNull();
    const document = join(import.meta.dirname, '..', '..', 'test/fixtures/libreoffice-protege.odt');
    expect(await check(await readFile(document))).toBeNull();
  });

  it('never takes a storage failure for a verdict, wherever it happens', async () => {
    const bytes = craftZip([{ content: text }, { name: 'b', content: text, method: 0 }]);
    const failing = (at: number) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, at));
        },
        async pull(controller) {
          // Après coup : la lecture attend déjà la suite.
          await new Promise((resolve) => setTimeout(resolve, 2));
          controller.error(new Error('stockage'));
        },
      });
    const results = await Promise.all(
      Array.from({ length: bytes.length - 1 }, (_, i) =>
        readAgain(
          {
            head: bytes.subarray(0, 520),
            size: bytes.length,
            marks: marksOf(bytes),
            open: () => Promise.resolve(failing(i + 1)),
          },
          { maxEntryBytes: LIMIT, maxTotalBytes: LIMIT },
        ).catch((error: unknown) => (error as Error).message),
      ),
    );
    expect(new Set(results)).toEqual(new Set(['stockage']));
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

describe('archive morcelée dans un ancien document Office (D-126)', () => {
  const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const before = Buffer.concat([OLE, Buffer.alloc(3000, 7)]);
  const foreign = Buffer.from(Array.from({ length: 512 }, (_, i) => (i * 37 + (i >> 3)) % 251));
  const after = Buffer.alloc(700, 5);
  const packed = deflateRawSync(text);
  /** Un en-tête, le nom « a.xml » et les données. */
  const entryBytes = 30 + 5 + packed.length;
  const entry = (name: string, more: Partial<CraftedEntry> = {}): CraftedEntry => ({
    name: `${name}.xml`,
    content: text,
    ...more,
  });
  const three = [entry('a'), entry('b'), entry('c')];
  /** Un document dont l'archive est coupée à `cut` par un secteur étranger, comme PowerPoint les range. */
  const torn = (zip: Buffer, cut: number, start = before): Buffer =>
    Buffer.concat([start, zip.subarray(0, cut), foreign, zip.subarray(cut), after]);

  it('admits an archive whose table leads to nothing, or to whole entries', async () => {
    // Coupée entre deux entrées, dans une entrée que la table n'atteint plus, dans la table.
    const table = craftZip(three, { without: 'table' }).length;
    for (const cut of [
      entryBytes,
      entryBytes + 60,
      2 * entryBytes,
      table,
      table + 20,
      table + 60,
    ]) {
      for (const chunk of [1, 65_536]) {
        expect([cut, await check(torn(craftZip(three), cut), { chunk })]).toEqual([cut, null]);
      }
    }
  });

  it('admits it behind any other content as well (D-131)', async () => {
    for (const start of ['MZ', '%PDF-1.4', 'SQLite format 3\0']) {
      const other = Buffer.concat([Buffer.from(start), before.subarray(8)]);
      const bytes = torn(craftZip(three), entryBytes, other);
      expect([start, await check(bytes)]).toEqual([start, null]);
    }
  });

  const whole = text.toString('latin1');
  // La table d'une archive coupée après sa première entrée : tout ce qui suit a glissé avec elle.
  const last = (more: Partial<CraftedEntry>) =>
    fragments(torn(craftZip([entry('a'), entry('b', more)]), entryBytes));

  it('refuses an entry that software would open and that nobody can read here', async () => {
    expect((await last({})).reason).toBeNull();
    const refused: [Partial<CraftedEntry>, string][] = [
      [{ flags: 1 }, 'encrypted'],
      [{ flags: 64 }, 'limits'],
      [{ method: 12, data: packed }, 'limits'],
      [{ descriptor: 32, central: { crc: 3 } }, 'limits'],
      [{ descriptor: 32, local: { packed: 40 } }, 'limits'],
      [{ central: { method: 0 } }, 'limits'],
      [{ central: { size: 3 } }, 'limits'],
      [{ central: { crc: 3 } }, 'limits'],
      [{ central: { packed: 0xffffffff, extra: zip64Values(packed.length) } }, 'limits'],
      [{ content: Buffer.alloc(LIMIT) }, 'limits'],
      [{ content: craftZip([entry('d', { flags: 1 })]) }, 'encrypted'],
    ];
    for (const [more, reason] of refused)
      expect([more, (await last(more)).reason]).toEqual([more, reason]);
  });

  it('hands over whole entries, whether their sizes come before or after them', async () => {
    for (const more of [{}, { descriptor: 32 }, { descriptor: 32, method: 0 }] as const) {
      expect([more, await last(more)]).toEqual([more, { reason: null, kept: [whole, whole] }]);
    }
    const lone = craftZip([entry('a', { descriptor: 32 })], { without: 'table' });
    const bytes = Buffer.concat([before, lone, after]);
    expect(await fragments(bytes)).toEqual({ reason: null, kept: [whole] });
    // Coupée en plus : chaque logiciel l'arrêterait ailleurs.
    expect((await fragments(torn(lone, 50))).reason).toBe('limits');
  });

  it('refuses a broken entry whose size is said in zip64, or too large to be kept', async () => {
    const wide = { packed: 0xffffffff, size: 0xffffffff, extra: zip64Extra(text.length, 9) };
    const large = { crc: 1, packed: 5 * 2 ** 20, size: 9 };
    for (const local of [wide, large]) {
      const lone = craftZip([entry('a', { local })], { without: 'table' });
      const room = Buffer.alloc(6 * 2 ** 20);
      expect((await fragments(Buffer.concat([before, lone, room]))).reason).toBe('limits');
    }
  });

  it('does not ask the storage once per small entry', async () => {
    const many = Array.from({ length: 500 }, (_, i) => entry(String(i), { descriptor: 32 }));
    let opened = 0;
    let given = 0;
    const reason = await check(Buffer.concat([before, craftZip(many)]), {
      onOpen: () => {
        opened += 1;
      },
      onFragment: async (fragment) => {
        const parts: Uint8Array[] = [];
        for await (const part of await fragment.open()) parts.push(part);
        if (Buffer.concat(parts).equals(text)) given += 1;
        return true;
      },
    });
    expect([reason, given]).toEqual([null, 500]);
    expect(opened).toBeLessThan(20);
  });

  it('hands over what software keeps when it believes the announced size', async () => {
    for (const method of [0, 8]) {
      const lying = entry('a', { method, local: { size: 10 } });
      const lone = craftZip([lying], { without: 'table' });
      expect(await fragments(Buffer.concat([before, lone, after]))).toEqual({
        reason: null,
        kept: [whole, whole.slice(0, 10)],
      });
    }
  });

  it('does not ask the storage once per entry when something lies between them', async () => {
    const kinds: Partial<CraftedEntry>[] = [{}, { descriptor: 32 }, { local: { size: 9999 } }];
    for (const more of kinds) {
      const one = craftZip([entry('a', more)], { without: 'table' });
      const bytes = Buffer.concat([
        before,
        ...Array.from({ length: 400 }, () => [one, Buffer.from('x')]).flat(),
      ]);
      let opened = 0;
      let given = 0;
      const reason = await check(bytes, {
        onOpen: () => {
          opened += 1;
        },
        onFragment: async (fragment) => {
          for await (const part of await fragment.open()) given += part.length;
          return true;
        },
      });
      expect([more, reason, given]).toEqual([more, null, 400 * text.length]);
      expect(opened).toBeLessThan(20);
    }
  });

  it('takes a range that comes back short or changed for a failure, never for a verdict', async () => {
    const content = Buffer.from(randomBytes(LIMIT / 4).toString('hex'));
    const late: CraftedEntry = { name: 'a', content, descriptor: 32 };
    const bytes = Buffer.concat([before, craftZip([late], { without: 'table' }), after]);
    const spoiled = (spoil: (part: Buffer) => Buffer) => {
      let asked = 0;
      return readAgain(
        {
          head: bytes.subarray(0, 520),
          size: bytes.length,
          marks: marksOf(bytes),
          open: ({ start, end }) => {
            asked += 1;
            const part = Buffer.from(bytes.subarray(start, end + 1));
            return Promise.resolve(chunked(asked === 1 ? spoil(part) : part, 1000));
          },
        },
        { maxEntryBytes: LIMIT, maxTotalBytes: 100 * LIMIT },
        { onFragment: () => Promise.resolve(true) },
      );
    };
    expect(await spoiled((part) => part)).toBeNull();
    await expect(spoiled((part) => part.subarray(0, 900))).rejects.toThrow('incomplet');
  });

  it('fails when what it hands over is no longer what it has checked', async () => {
    // Plus grande que ce qui est gardé en mémoire : elle est redemandée au stockage pour l'antivirus.
    const content = randomBytes(3 * 2 ** 19);
    const late: CraftedEntry = { name: 'a', content, method: 0, descriptor: 32 };
    const bytes = Buffer.concat([before, craftZip([late], { without: 'table' }), after]);
    const read = readAgain(
      {
        head: bytes.subarray(0, 520),
        size: bytes.length,
        marks: marksOf(bytes),
        open: ({ start, end }) => Promise.resolve(chunked(bytes.subarray(start, end + 1), 65_536)),
      },
      { maxEntryBytes: 2 ** 30, maxTotalBytes: 2 ** 30 },
      {
        onFragment: async (fragment) => {
          bytes[before.length + 1000] = (bytes[before.length + 1000] ?? 0) ^ 1;
          let left = fragment.size;
          for await (const part of await fragment.open()) left -= part.length;
          return left === 0;
        },
      },
    );
    await expect(read).rejects.toThrow('changé');
  });

  it('stops at the first part that is not clean', async () => {
    let seen = 0;
    const zip = craftZip([entry('a', { descriptor: 32 }), entry('b', { descriptor: 32 })]);
    const reason = await check(Buffer.concat([before, zip, after]), {
      onFragment: () => {
        seen += 1;
        return Promise.resolve(false);
      },
    });
    expect([reason, seen]).toEqual([null, 1]);
  });

  it('does not read the same bytes again and again', async () => {
    // Des en-têtes de suite, dont les noms couvrent les suivants : tous mènent aux mêmes données.
    const content = randomBytes(LIMIT - 1);
    const model = craftZip([{ name: '', content }], { without: 'table' });
    const headers = Array.from({ length: 90 }, (_, i) => {
      const head = Buffer.from(model.subarray(0, 30));
      head.writeUInt16LE((89 - i) * 30, 26);
      return head;
    });
    let opened = 0;
    const reason = await check(Buffer.concat([before, ...headers, model.subarray(30), after]), {
      onOpen: () => {
        opened += 1;
      },
    });
    expect(reason).toBe('limits');
    expect(opened).toBeLessThan(90);
  });

  it('keeps a bounded amount of broken entries, however well they were compressed', async () => {
    const content = Buffer.alloc(3 * 2 ** 20);
    const broken = Array.from({ length: 12 }, (_, i) =>
      entry(String(i), { content, local: { size: 7 } }),
    );
    let given = 0;
    const reason = await check(Buffer.concat([before, craftZip(broken, { without: 'table' })]), {
      maxEntryBytes: 2 ** 30,
      onFragment: ({ size }) => {
        given += size;
        return Promise.resolve(true);
      },
    });
    expect(reason).toBe('limits');
    expect(given).toBeLessThanOrEqual(16 * 2 ** 20);
  });

  it('never asks for an empty range', async () => {
    const empty = { name: '', content: Buffer.alloc(0), method: 0, local: { size: 4 } };
    const lone = craftZip([empty], { without: 'table' });
    for (const bytes of [Buffer.concat([before, lone]), Buffer.concat([before, lone, after])]) {
      const asked: number[] = [];
      const reason = await check(bytes, {
        onOpen: (length) => asked.push(length),
      });
      expect(reason).toBeNull();
      expect(Math.min(...asked)).toBeGreaterThan(0);
    }
  });

  it('hands over the beginning of an entry cut in the middle', async () => {
    const random = Buffer.from(randomBytes(2000).toString('hex'));
    const zip = craftZip([{ name: 'a', content: random }, entry('b')]);
    const { reason, kept } = await fragments(torn(zip, 1200));
    expect(reason).toBeNull();
    // La seconde entrée est entière ; le reste vient de la première.
    const cut = kept.filter((part) => part !== whole);
    expect(cut.length).toBeGreaterThan(0);
    for (const part of cut) expect(part.slice(0, 1000)).toBe(random.toString('latin1', 0, 1000));
  });

  it('looks at every entry, even far from the end and out of any table', async () => {
    const far = (more: Partial<CraftedEntry>) =>
      fragments(
        Buffer.concat([
          before,
          craftZip([entry('a'), entry('b', more)], { without: 'end' }),
          Buffer.alloc(300_000, 5),
        ]),
      );
    expect(await far({})).toEqual({ reason: null, kept: [whole, whole] });
    expect(await far({ descriptor: 32 })).toEqual({ reason: null, kept: [whole, whole] });
    expect((await far({ flags: 1 })).reason).toBe('encrypted');
  });

  it('ignores a header torn from its entry, whose method does not exist', async () => {
    const lone = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(200, 0xff)]);
    lone.writeUInt16LE(3, 26);
    lone.writeUInt16LE(3, 28);
    expect(await check(Buffer.concat([before, lone, after]))).toBeNull();
    lone.writeUInt16LE(93, 8);
    lone.writeUInt16LE(0, 6);
    expect(await check(Buffer.concat([before, lone, after]))).toBe('limits');
  });

  it('reads again the archives found in what it hands over', async () => {
    const nested = (more: Partial<CraftedEntry>) =>
      last({ content: craftZip([entry('d', more)]), descriptor: 32 });
    expect((await nested({})).reason).toBeNull();
    expect((await nested({ flags: 1 })).reason).toBe('encrypted');
  });

  it('follows the positions counted from the start of the document as well', async () => {
    const start = before.length;
    // Des entrées saines, dont seule la ligne de table ment : la suivre est le seul moyen de le voir.
    const lying = (at: number) => entry('b', { central: { at, crc: 3 } });
    const place = start + entryBytes + 512;
    expect(await check(torn(craftZip([entry('a'), lying(entryBytes + 1)]), entryBytes))).toBeNull();
    // L'entrée, atteinte depuis le début du document.
    expect(await check(torn(craftZip([entry('a'), lying(place)]), entryBytes))).toBe('limits');
    // La table elle-même, dont la taille annoncée est fausse.
    const zip = craftZip([entry('a'), lying(place)], {
      tableAt: start + 2 * entryBytes + 512,
      tableBytes: 7,
    });
    expect(await check(torn(zip, entryBytes))).toBe('limits');
    expect(await check(torn(craftZip(three, { tableBytes: 7 }), entryBytes))).toBeNull();
  });

  it('gives up on too many entries', async () => {
    const many = (length: number) =>
      craftZip(
        Array.from({ length }, (_, i) => ({
          name: String(i),
          content: Buffer.from('a'),
          method: 0,
        })),
      );
    expect(await check(Buffer.concat([before, many(6000)]))).toBeNull();
    expect(await check(Buffer.concat([before, many(10_001)]))).toBe('limits');
  });

  it('tells the macros of what it reads there', async () => {
    let seen = false;
    const sheet = Buffer.from('vnd.ms-excel.macrosheet+xml');
    const bytes = torn(
      craftZip([entry('a'), { name: '[Content_Types].xml', content: sheet }]),
      entryBytes,
    );
    const open = ({ start, end }: { start: number; end: number }) =>
      Promise.resolve(chunked(bytes.subarray(start, end + 1), 100));
    const limits = { maxEntryBytes: LIMIT, maxTotalBytes: 100 * LIMIT };
    const read = readAgain(
      { head: bytes.subarray(0, 520), size: bytes.length, marks: marksOf(bytes), open },
      limits,
      {
        onFragment: () => Promise.resolve(true),
        onMacros: () => {
          seen = true;
        },
      },
    );
    expect([await read, seen]).toEqual([null, true]);
  });
});

describe('macros vues pendant la seconde lecture (D-125)', () => {
  const vba = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.alloc(600),
    Buffer.from('_VBA_PROJECT', 'utf16le'),
  ]);
  const macros = async (bytes: Buffer): Promise<boolean> => {
    let seen = false;
    const reason = await readAgain(
      {
        head: bytes.subarray(0, 520),
        size: bytes.length,
        marks: marksOf(bytes),
        open: ({ start, end }) => Promise.resolve(chunked(bytes.subarray(start, end + 1), 100)),
      },
      { maxEntryBytes: LIMIT, maxTotalBytes: 100 * LIMIT },
      {
        onMacros: () => {
          seen = true;
        },
      },
    );
    expect(reason).toBeNull();
    return seen;
  };
  const document = craftZip([
    { name: 'word/document.xml', content: text },
    { name: 'word/autre-nom.dat', content: vba },
  ]);

  it.each<[string, Buffer, boolean]>([
    ['un projet VBA, quel que soit son nom', document, true],
    [
      'un document à macros dans une archive',
      craftZip([{ name: 'a.docm', content: document, method: 0 }]),
      true,
    ],
    [
      'une feuille de macros Excel 4',
      craftZip([
        { name: '[Content_Types].xml', content: Buffer.from('vnd.ms-excel.macrosheet+xml') },
      ]),
      true,
    ],
    [
      'un document LibreOffice à macros',
      craftZip([
        { name: 'mimetype', content: text, method: 0 },
        { name: 'Basic/script-lc.xml', content: text },
      ]),
      true,
    ],
    [
      'un type et des scripts rangés dans deux archives différentes',
      craftZip([
        { name: 'mimetype', content: text },
        { name: 'b.zip', content: craftZip([{ name: 'Scripts/python/a.py', content: text }]) },
      ]),
      false,
    ],
    ['un document ordinaire', craftZip([{ name: 'word/document.xml', content: text }]), false],
  ])('%s', async (_name, bytes, expected) => {
    expect(await macros(bytes)).toBe(expected);
  });
});

describe('createZipFinder', () => {
  it('finds every place once, in order, wherever the chunks are cut', () => {
    const mark = Buffer.from('PK\u0003\u0004');
    const bytes = Buffer.concat([
      mark,
      Buffer.from('PKPK\u0003'),
      mark,
      mark,
      Buffer.from('PK\u0005\u0006PK'),
    ]);
    for (let chunk = 1; chunk <= bytes.length; chunk += 1) {
      expect([chunk, marksOf(bytes, chunk)]).toEqual([chunk, { headers: [0, 9, 13], ends: [17] }]);
    }
  });

  it('gives up on too many of them', () => {
    const mark = Buffer.from('PK\u0003\u0004');
    expect(marksOf(Buffer.concat(Array<Buffer>(10_000).fill(mark)))?.headers).toHaveLength(10_000);
    expect(marksOf(Buffer.concat(Array<Buffer>(10_001).fill(mark)))).toBeNull();
  });
});

describe('archive cachée dans un contenu qui n’en est pas une (D-131)', () => {
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7)]);
  const program = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(3000, 7)]);
  // Plus loin de la fin que ce que regarde un logiciel qui cherche une table.
  const far = Buffer.alloc(300_000, 5);
  const whole = text.toString('latin1');
  const entry = (more: Partial<CraftedEntry> = {}): CraftedEntry => ({ content: text, ...more });
  const hidden = (more: Partial<CraftedEntry>, start = photo) =>
    fragments(Buffer.concat([start, craftZip([entry(more)]), far]));

  it('hands over every entry the antivirus skips, however far from the end', async () => {
    expect(await hidden({ descriptor: 32 })).toEqual({ reason: null, kept: [whole] });
    expect(await hidden({})).toEqual({ reason: null, kept: [whole] });
    // Derrière un programme aussi : ClamAV ne le lit que s'il ne le prend pas pour autre chose (un tar).
    expect(await hidden({ descriptor: 32 }, program)).toEqual({ reason: null, kept: [whole] });
    expect(await hidden({}, program)).toEqual({ reason: null, kept: [whole] });
    const cut = craftZip([entry({ content: Buffer.from(randomBytes(2000).toString('hex')) })]);
    const torn = Buffer.concat([photo, cut.subarray(0, 1200), far]);
    const { reason, kept } = await fragments(torn);
    expect(reason).toBeNull();
    expect(kept.length).toBeGreaterThan(0);
  });

  it('refuses what software would open and nobody can read here', async () => {
    const refused: [Partial<CraftedEntry>, string][] = [
      [{ flags: 1 }, 'encrypted'],
      // 7-Zip et `unzip` déchiffrent malgré un indicateur inconnu.
      [{ flags: 0x8001 }, 'encrypted'],
      [{ method: 14 }, 'limits'],
      [{ name: '', method: 14 }, 'limits'],
      [{ name: 'a\u0001b', method: 14 }, 'limits'],
      [
        { local: { packed: 0xffffffff, size: 0xffffffff, extra: zip64Extra(text.length, 9) } },
        'limits',
      ],
    ];
    for (const [more, reason] of refused)
      expect([more, (await hidden(more)).reason]).toEqual([more, reason]);
  });

  it('refuses an end told in zip64, wherever it is', async () => {
    const zip = craftZip([entry()], { beforeEnd: zip64End(1, 51, 0) });
    expect((await fragments(Buffer.concat([photo, zip, far]))).reason).toBe('limits');
  });

  it('admits an archive kept whole in a disk image or another archive', async () => {
    const zip = craftZip([entry(), entry({ name: 'b', descriptor: 32 })]);
    const image = Buffer.concat([Buffer.alloc(1024), zip, Buffer.alloc(1024), zip, far]);
    expect(await fragments(image)).toEqual({ reason: null, kept: [whole, whole, whole, whole] });
  });

  /** Un en-tête tel que le code d'un programme en contient par hasard : la signature, puis n'importe quoi. */
  const chance = (name: string, extra?: Uint8Array) =>
    craftZip([{ name, content: text, method: 14, flags: 1, ...(extra && { local: { extra } }) }], {
      without: 'table',
    });
  /** Une extension dont le seul champ déborde de la place qui reste. */
  const overflowing = (length: number) =>
    Buffer.concat([Buffer.from([7, 7, 255, 255]), Buffer.alloc(length - 4, 7)]);

  it('ignores a signature met by chance, that no software takes for an entry', async () => {
    // Un octet nul dans le nom : 7-Zip passe son chemin.
    expect(await fragments(Buffer.concat([program, chance('a\0b'), far]))).toEqual({
      reason: null,
      kept: [],
    });
    // Des zéros derrière une autre signature ne font pas une entrée d'où partir.
    const zeros = Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(600)]);
    const both = Buffer.concat([program, zeros, chance('a\0b'), far]);
    expect(await fragments(both)).toEqual({ reason: null, kept: [] });
    // Au bout du nom, il les admet, autant qu'il y en a.
    for (const name of ['ab\0', 'ab\0\0', '\0\0\0']) {
      const bytes = Buffer.concat([program, chance(name), far]);
      expect([name, (await fragments(bytes)).reason]).toEqual([name, 'encrypted']);
    }
  });

  it('ignores one whose extra field runs over, as 7-Zip does', async () => {
    const lone = async (header: Buffer) =>
      (await fragments(Buffer.concat([program, header, far]))).reason;
    expect(await lone(chance('', overflowing(4)))).toBeNull();
    expect(await lone(chance('a', overflowing(517)))).toBeNull();
    // Peu de place perdue, et un nom : 7-Zip y voit une entrée abîmée.
    expect(await lone(chance('a', overflowing(516)))).toBe('encrypted');
    // Bien formée, ou avec un reste trop court pour un champ : une entrée comme une autre.
    expect(await lone(chance('', Buffer.from([7, 7, 2, 0, 1, 1])))).toBe('encrypted');
    expect(await lone(chance('', Buffer.from([7, 7, 2])))).toBe('encrypted');
  });

  it('spends nothing on headers whose method does not exist', async () => {
    // Un fichier qui ne fait que citer la signature, avec du texte derrière : autant de noms de 8 Kio.
    const line = Buffer.from('PK\u0003\u0004'.padEnd(64, ' '));
    const list = Buffer.concat([Buffer.from('# '), ...Array<Buffer>(600).fill(line)]);
    expect(await fragments(list)).toEqual({ reason: null, kept: [] });
  });

  it('takes nothing for chance as soon as there is an entry, or a table', async () => {
    // Parti d'une autre entrée, 7-Zip ne regarde plus d'aussi près : il la suit, ou remonte par la table.
    const trap = chance('a\0b');
    const lone = (more: Partial<CraftedEntry>) => craftZip([entry(more)], { without: 'table' });
    const inside = Buffer.concat([text, trap, text]);
    const behind: Record<string, Buffer> = {
      entière: Buffer.concat([lone({}), trap]),
      'tailles tardives': Buffer.concat([lone({ descriptor: 32 }), trap]),
      abîmée: Buffer.concat([lone({ local: { size: 3 } }), trap]),
      'méthode inconnue': Buffer.concat([lone({ method: 50 }), trap]),
      'dans ses données': lone({ content: inside, method: 0, descriptor: 32 }),
      'bien plus loin': Buffer.concat([lone({}), far, trap]),
      'avant elle': Buffer.concat([trap, far, lone({})]),
      'table seule': craftZip([{ name: 'a\0b', content: text, method: 14 }]),
      'table qui mène ailleurs': craftZip([
        { name: 'a\0b', content: text, method: 14, central: { at: 9 } },
      ]),
      'table écartée de sa fin': craftZip([{ name: 'a\0b', content: text, method: 14 }, entry()], {
        beforeEnd: Buffer.alloc(50),
      }),
    };
    for (const [name, bytes] of Object.entries(behind)) {
      for (const rest of [Buffer.alloc(0), far]) {
        const { reason } = await fragments(Buffer.concat([program, bytes, rest]));
        expect([name, reason]).toEqual([name, 'limits']);
      }
    }
  });

  it('follows a table from every end that leads to it', async () => {
    // Une fausse fin, placée avant, mène à la même table en comptant d'ailleurs.
    const lying = entry({ local: { method: 50 } });
    const tableAt = craftZip([lying], { without: 'table' }).length;
    const zip = craftZip([lying]);
    const lure = Buffer.alloc(22);
    lure.write('PK\u0005\u0006', 'latin1');
    lure.writeUInt32LE(photo.length + lure.length + tableAt, 16);
    expect((await fragments(Buffer.concat([photo, zip]))).reason).toBe('limits');
    expect((await fragments(Buffer.concat([photo, lure, zip]))).reason).toBe('limits');
  });

  it('refuses a table that leads out of the content', async () => {
    // `unzip` relit alors ce qu'il avait en mémoire, et peut y trouver une entrée que rien n'annonce.
    const zip = craftZip([entry({ local: { method: 21 }, central: { at: 2 ** 32 - 80 } })]);
    expect((await fragments(Buffer.concat([photo, zip]))).reason).toBe('limits');
  });

  it('asks the storage little, however many tables there are', async () => {
    const end = craftZip([]);
    const table = craftZip([entry()], { without: 'end' });
    const asked = async (bytes: Buffer) => {
      let count = 0;
      await check(bytes, { onOpen: () => (count += 1) });
      return count;
    };
    expect(await asked(Buffer.concat([photo, ...Array<Buffer>(9_999).fill(end)]))).toBeLessThan(10);
    // Toutes vers la même table.
    const ends = Array.from({ length: 1500 }, (_, i) => {
      const one = Buffer.from(end);
      one.writeUInt32LE(51 + i * end.length, 12);
      return one;
    });
    expect(await asked(Buffer.concat([photo, table, ...ends]))).toBeLessThan(10);
  });
});

describe('readAgain, contenus que l’antivirus prend pour un tar ou un disque (D-132)', () => {
  const file = { content: text };

  it('refuses what is not what the antivirus takes it for, wherever it is', async () => {
    for (const [name, bytes] of Object.entries({
      ...mistaken(text, deflateRawSync(text)),
      ...misread(deflateRawSync(text)),
    })) {
      for (const chunk of [100, 65_536]) {
        expect([name, await check(bytes, { chunk })]).toEqual([name, 'limits']);
      }
      const inZip = craftZip([{ content: bytes }]);
      expect([name, await check(inZip)]).toEqual([name, 'limits']);
      const inTar = craftTar([file, { content: bytes }]);
      expect([name, await check(inTar)]).toEqual([name, 'limits']);
    }
    // La même chose, un octet plus loin, ne trompe personne.
    const packed = deflateRawSync(text);
    expect(await check(craftGzip(`${'n'.repeat(248)}ustar`, packed))).toBeNull();
    expect(await check(craftGzip(`${'n'.repeat(503)}EFI PART`, packed))).toBeNull();
  });

  it('accepts a tar read to its last byte', async () => {
    const long = { name: '././@LongLink', type: 'L', content: Buffer.from(`${'d/'.repeat(80)}\0`) };
    const pax = attribute('mtime', '1700000000');
    const tars: Record<string, Buffer> = {
      ordinaire: craftTar([{ name: 'd/', type: '5' }, file, { name: 'vide' }, file]),
      'ancien genre de fichier': craftTar([{ ...file, type: '\0' }]),
      'marque de GNU': craftTar([{ ...file, fields: [[257, 'ustar  \0']] }]),
      'champs sans zéros devant': craftTar([
        {
          ...file,
          fields: [
            [100, '   644 \0'],
            [108, '\0'.repeat(16)],
          ],
        },
      ]),
      'numéro en binaire': craftTar([{ ...file, fields: [[108, '\x80\0\0\0\x01\x02\x03\x04']] }]),
      'nom de cent caractères': craftTar([{ ...file, name: 'n'.repeat(100) }]),
      'ancien tar': craftTar([{ ...file, fields: [[257, '\0'.repeat(8)]] }]),
      'taille redite par un attribut': craftTar([
        attribute('size', String(text.length)),
        file,
        file,
      ]),
      'octet de contrôle dans un nom': craftTar([file, { ...file, name: 'Icon\r' }]),
      'nom à deux-points': craftTar([{ ...file, name: '03f0:002a' }]),
      'nom accentué': craftTar([{ ...file, name: '\xc3\xa9t\xc3\xa9.txt' }]),
      liens: craftTar([file, { type: '1', fields: [[157, 'a.txt']] }, { type: '2' }]),
      'nom long': craftTar([long, file]),
      'en-tête étendu': craftTar([{ ...pax, type: 'g' }, pax, file]),
      'sans fin': craftTar([file], Buffer.alloc(0)),
      'fin longue': craftTar([file], Buffer.alloc(20 * 512)),
      'dans un tar': craftTar([{ content: craftTar([file]) }]),
      'avec un zip': craftTar([{ content: craftZip([file]) }, file]),
      // Des outils anciens comptent les octets avec leur signe : 512 de moins pour deux lettres accentuées.
      'somme signée': (() => {
        const tar = craftTar([{ ...file, name: '\xc3\xa9' }]);
        const sum = Number.parseInt(tar.toString('latin1', 148, 154), 8) - 512;
        tar.write(sum.toString(8).padStart(6, '0'), 148);
        return tar;
      })(),
    };
    for (const [name, bytes] of Object.entries(tars)) {
      for (const chunk of [100, 65_536]) {
        expect([name, await check(bytes, { chunk })]).toEqual([name, null]);
      }
      expect([name, await check(craftZip([{ content: bytes }]))]).toEqual([name, null]);
    }
  });

  it('refuses a tar that is not read to its last byte', async () => {
    const one = (entry: CraftedTarEntry) => craftTar([{ ...file, ...entry }]);
    const tars: Record<string, Buffer> = {
      'somme fausse': one({ broken: [[0, 'b']] }),
      'seconde somme fausse': craftTar([file, { ...file, broken: [[0, 'b']] }]),
      'seconde marque absente': craftTar([file, { ...file, fields: [[257, 'autre']] }]),
      'sans nom': one({ name: '' }),
      'octet de contrôle dans le premier nom': one({ name: 'a\x01b' }),
      'fin de PDF dans l’en-tête': one({ fields: [[345, '%PDF-1.4']] }),
      'taille différente redite par un attribut': craftTar([attribute('size', '512'), file]),
      'taille redite deux fois': craftTar([
        attribute('size', String(text.length)),
        attribute('size', String(text.length)),
        file,
      ]),
      'taille redite pour toutes les entrées': craftTar([
        attribute('size', String(text.length), 'g'),
        file,
      ]),
      'attribut de fichier à trous': craftTar([attribute('SCHILY.realsize', '9'), file]),
      'nom qui reprend après un octet nul': one({ name: 'a\0b' }),
      'lien qui reprend après un octet nul': one({ fields: [[157, 'a\0b']] }),
      'champ numérique illisible': one({ fields: [[100, 'mode']] }),
      'taille illisible': one({ size: 'x'.repeat(12) }),
      'taille coupée': one({ size: '0000\x000000001' }),
      'taille en binaire': one({ size: '\x80\0\0\0\0\0\0\0\0\0\x11\x30' }),
      'taille absente': one({ size: '\0'.repeat(12) }),
      'entrée trop grosse': one({ content: Buffer.alloc(LIMIT) }),
      'fichier à trous': one({ type: 'S' }),
      'genre inconnu': one({ type: 'Z' }),
      'dossier avec une taille': one({ type: '5' }),
      'dossier avec une taille, sans données': craftTar([{ type: '5', size: '00000001000\x00' }]),
      'marque sans fin': one({ fields: [[262, 'x']] }),
      'données coupées': craftTar([file]).subarray(0, 1024),
      'en-tête coupé': craftTar([file], Buffer.from('a')),
      'bloc incomplet': one({ padding: 7 }),
      'entrée après la fin': Buffer.concat([craftTar([file]), craftTar([file])]),
      // 7-Zip y retrouverait l'entrée (mesuré avec la version 26).
      'entrée dans un nom long': craftTar([{ type: 'K', content: craftTar([file]) }]),
      'nom long qui reprend': craftTar([{ type: 'L', content: Buffer.from('a\x00b\x00') }]),
      'attributs qui débordent': craftTar([
        { type: 'x', content: Buffer.from('9 a=bcd\n9 a=b\n') },
      ]),
      'attribut plus long que les données': craftTar([
        { type: 'x', content: Buffer.from('99 a=b\n') },
      ]),
      'attribut sans retour à la ligne': craftTar([{ type: 'x', content: Buffer.from('7 a=bcd') }]),
      'attributs sans longueur': craftTar([{ type: 'x', content: Buffer.from('a=bcd\n') }]),
      'attributs suivis d’autre chose': craftTar([
        { type: 'g', content: Buffer.from('8 a=bcd\n\0\0') },
      ]),
      'en-tête étendu énorme': craftTar([attribute('a', 'n'.repeat(2 ** 20))]),
    };
    for (const [name, bytes] of Object.entries(tars)) {
      expect([
        name,
        await check(bytes, { maxEntryBytes: name.includes('énorme') ? 2 ** 24 : LIMIT }),
      ]).toEqual([name, 'limits']);
    }
    const nested = (depth: number): Buffer =>
      depth === 0 ? craftTar([file]) : craftTar([{ content: nested(depth - 1) }]);
    expect(await check(nested(8), { maxEntryBytes: 2 ** 24 })).toBeNull();
    expect(await check(nested(9), { maxEntryBytes: 2 ** 24 })).toBe('limits');
    const folders = (count: number) =>
      craftTar(Array<CraftedTarEntry>(count).fill({ name: 'd/', type: '5' }));
    expect(await check(folders(99_999))).toBeNull();
    expect(await check(folders(100_001))).toBe('limits');
    const many = (count: number) => craftTar(Array<CraftedTarEntry>(count).fill({}));
    expect(await check(many(10_000))).toBeNull();
    expect(await check(many(10_001))).toBe('limits');
  });

  it('reads on their own the archives hidden in the files of a tar', async () => {
    const program = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(700, 7), craftZip([file])]);
    for (const tar of [
      craftTar([{ content: program }]),
      craftTar([{ content: craftTar([{ content: program }]) }]),
    ]) {
      expect(await fragments(tar)).toEqual({ reason: null, kept: [text.toString('latin1')] });
    }
  });

  it('refuses a tar whose first name is the start of another format', async () => {
    const starts = [
      'MZ',
      'BZh9',
      'Rar!',
      '%PDF-1.4',
      '{\\rtf1',
      'MSCF',
      'begin 644 a',
      'From: a',
      'X-Autre: a',
      'From a',
      '\x60\xea',
      '\xca\xfe\xba\xbe',
    ];
    for (const name of starts) {
      expect([name, await check(craftTar([{ ...file, name }]))]).toEqual([name, 'limits']);
      // Plus loin, un nom n'est qu'un nom, sauf si des logiciels cherchent ce début partout.
      if (['Rar!', '%PDF-1.4', 'MSCF'].includes(name)) continue;
      expect([name, await check(craftTar([file, { ...file, name }]))]).toEqual([name, null]);
    }
  });

  it('refuses, in what the antivirus skips, the start of a format looked for further on', async () => {
    for (const sign of ['%PDF-1.4', 'Rar!', '7z\xbc\xaf', 'MSCF']) {
      const name = { type: 'L', content: Buffer.from(`${sign}\0`, 'latin1') };
      for (const extra of [attribute('a', sign), name]) {
        expect([sign, await check(craftTar([extra, file]))]).toEqual([sign, 'limits']);
      }
    }
  });
});
