import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  blindSpots,
  type CraftedEntry,
  craftZip,
  zip64Extra,
  zip64Values,
} from '../../test/crafted-zip.ts';
import { storedZip } from './stored-zip.ts';
import { readAgain } from './zip-check.ts';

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
  onFragment?: (bytes: Buffer) => void;
}
const check = (bytes: Uint8Array, opts: CheckOptions = {}) =>
  readAgain(
    {
      head: bytes.subarray(0, 8),
      size: bytes.length,
      open: ({ start, end }) =>
        Promise.resolve(chunked(bytes.subarray(start, end + 1), opts.chunk ?? 65_536)),
    },
    { maxEntryBytes: opts.maxEntryBytes ?? LIMIT, maxTotalBytes: 100 * LIMIT },
    opts.onFragment === undefined ? {} : { onFragment: opts.onFragment },
  );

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

  it('reads to the end the archives made for the antivirus (D-126)', async () => {
    expect(await check(storedZip([]))).toBeNull();
    expect(await check(storedZip([text, Buffer.from('b'), text]))).toBeNull();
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
    // Derrière certains contenus, l'antivirus ne cherche pas d'archive : seuls ceux vérifiés sont admis.
    expect(await check(Buffer.concat([Buffer.alloc(300), zip]))).toBe('limits');
    // Ni d'entrée dont les tailles viennent après elle ; à l'intérieur, l'archive est extraite, donc lue.
    const late = craftZip([{ content: text, descriptor: 32 }]);
    expect(await check(Buffer.concat([program, late]))).toBe('limits');
    expect(await check(Buffer.concat([program, craftZip([{ content: late }])]))).toBeNull();
    // À l'intérieur d'un ZIP, on ne peut pas revenir la lire.
    expect(await check(craftZip([{ content: Buffer.concat([program, zip]) }]))).toBe('limits');
    // La signature seule, au hasard d'une photo ou d'une vidéo, ne compte pas.
    const photo = Buffer.concat([
      Buffer.alloc(500, 7),
      Buffer.from('PK\u0005\u0006'),
      Buffer.alloc(90, 7),
    ]);
    expect(await check(photo)).toBeNull();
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
            head: bytes.subarray(0, 8),
            size: bytes.length,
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
    const onFragment = () => undefined;
    for (const cut of [
      entryBytes,
      entryBytes + 60,
      2 * entryBytes,
      table,
      table + 20,
      table + 60,
    ]) {
      for (const chunk of [1, 65_536]) {
        expect([cut, await check(torn(craftZip(three), cut), { chunk, onFragment })]).toEqual([
          cut,
          null,
        ]);
      }
    }
  });

  it('refuses it behind any other content', async () => {
    for (const start of ['MZ', '%PDF-1.4']) {
      const other = Buffer.concat([Buffer.from(start), before.subarray(8)]);
      expect(await check(torn(craftZip(three), entryBytes, other))).toBe('limits');
    }
  });

  /** Ce que l'antivirus doit lire à part, avec le verdict. */
  const fragments = async (bytes: Buffer) => {
    const kept: string[] = [];
    const reason = await check(bytes, {
      onFragment: (fragment) => {
        kept.push(fragment.toString('latin1'));
      },
    });
    return { reason, kept };
  };
  const whole = text.toString('latin1');
  // La table d'une archive coupée après sa première entrée : tout ce qui suit a glissé avec elle.
  const last = (more: Partial<CraftedEntry>) =>
    fragments(torn(craftZip([entry('a'), entry('b', more)]), entryBytes));

  it('refuses an entry that software would open and that nobody can read here', async () => {
    expect(await last({})).toEqual({ reason: null, kept: [] });
    const refused: [Partial<CraftedEntry>, string][] = [
      [{ flags: 1 }, 'encrypted'],
      [{ flags: 64 }, 'limits'],
      [{ method: 12, data: packed }, 'limits'],
      [{ method: 0, descriptor: 32 }, 'limits'],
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

  it('hands over what the antivirus skips by itself: late sizes, false sizes', async () => {
    expect(await last({ descriptor: 32 })).toEqual({ reason: null, kept: [whole] });
    const wide = { packed: 0xffffffff, size: 0xffffffff, extra: zip64Extra(text.length, 9) };
    const lone = craftZip([entry('a', { local: wide })], { without: 'table' });
    expect(await fragments(Buffer.concat([before, lone, after]))).toEqual({
      reason: null,
      kept: [whole],
    });
    // Personne pour les faire analyser : refusé.
    expect(await check(Buffer.concat([before, lone, after]))).toBe('limits');
  });

  it('hands over the beginning of an entry cut in the middle', async () => {
    const random = Buffer.from(randomBytes(2000).toString('hex'));
    const zip = craftZip([{ name: 'a', content: random }, entry('b')]);
    const { reason, kept } = await fragments(torn(zip, 1200));
    expect(reason).toBeNull();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.length).toBeGreaterThan(1000);
    expect(kept[0]?.slice(0, 1000)).toBe(random.toString('latin1', 0, 1000));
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
    expect(await far({})).toEqual({ reason: null, kept: [] });
    expect(await far({ descriptor: 32 })).toEqual({ reason: null, kept: [whole] });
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
    const bad = entry('b', { flags: 1 });
    // L'entrée, atteinte depuis le début du document.
    const absolute = craftZip([entry('a'), { ...bad, central: { at: start + entryBytes + 512 } }]);
    expect(await check(torn(absolute, entryBytes))).toBe('encrypted');
    // La table elle-même, dont la taille annoncée est fausse.
    const placed = { ...bad, central: { at: start + entryBytes + 512 } };
    const zip = craftZip([entry('a'), placed], {
      tableAt: start + 2 * entryBytes + 512,
      tableBytes: 7,
    });
    expect(await check(torn(zip, entryBytes))).toBe('encrypted');
    expect(await check(torn(craftZip(three, { tableBytes: 7 }), entryBytes))).toBeNull();
  });

  it('gives up on too many entries', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      name: String(i),
      content: Buffer.from('a'),
      method: 0,
    }));
    expect(await check(torn(craftZip(many), 32))).toBe('limits');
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
    const read = readAgain({ head: bytes.subarray(0, 8), size: bytes.length, open }, limits, {
      onMacros: () => {
        seen = true;
      },
    });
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
        head: bytes.subarray(0, 8),
        size: bytes.length,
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
