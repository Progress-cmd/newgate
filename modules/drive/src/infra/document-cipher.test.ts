import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { degrees, PDFDocument } from '@cantoo/pdf-lib';
import officeCrypto from 'officecrypto-tool';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { MAX_PROTECTABLE_BYTES, type ProtectableKind } from '../domain/protection.ts';
import { TEMPORARY_PREFIX } from './pdf-cipher.ts';
import { type CipherOrder, DocumentCipherError } from './cipher-order.ts';
import { runCipher } from './document-cipher.ts';

const PASSWORD = 'une phrase été longue';

async function readPdf(bytes: Uint8Array, password?: string) {
  const task = getDocument({
    data: Uint8Array.from(bytes),
    verbosity: 0,
    ...(password === undefined ? {} : { password }),
  });
  try {
    const document = await task.promise;
    const { info } = await document.getMetadata();
    const text: string[] = [];
    for (let n = 1; n <= document.numPages; n += 1) {
      const { items } = await (await document.getPage(n)).getTextContent();
      text.push(items.map((item) => ('str' in item ? item.str : '')).join(''));
    }
    return { title: (info as { Title?: string }).Title, text };
  } finally {
    await task.destroy();
  }
}

const run = async (
  action: CipherOrder['action'],
  kind: ProtectableKind,
  bytes: Uint8Array,
  password = PASSWORD,
) => Buffer.from(await runCipher({ action, kind, bytes: Uint8Array.from(bytes), password }));
const refusal = (reason: string) => ({ name: 'DocumentCipherError', reason });

async function pdf(pages = 3, packed = false) {
  const document = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    document.addPage([200, 200]).drawText(`Page ${String(i)}`, { rotate: degrees(10) });
  }
  document.setTitle('Titre confidentiel');
  return document.save({ useObjectStreams: packed });
}
const template = (name: string) =>
  readFile(new URL(`../office/templates/blank.${name}`, import.meta.url));

describe('a PDF', () => {
  it.each([
    ['plain objects', false],
    ['packed objects, as recent software writes them', true],
  ])('opens only with its password, and keeps its content: %s', async (_, packed) => {
    const plain = await pdf(3, packed);
    const locked = await run('protect', 'pdf', plain);
    // Un autre lecteur que la bibliothèque : celui de la visionneuse.
    await expect(readPdf(locked)).rejects.toMatchObject({ name: 'PasswordException' });
    await expect(readPdf(locked, 'faux')).rejects.toMatchObject({ name: 'PasswordException' });
    const content = { title: 'Titre confidentiel', text: ['Page 0', 'Page 1', 'Page 2'] };
    expect(await readPdf(locked, PASSWORD)).toEqual(content);

    const back = await run('unprotect', 'pdf', locked);
    expect(await readPdf(back)).toEqual(content);
    // Ni résidu, ni double.
    expect(back.length).toBeLessThan(plain.length * 1.5);
  });

  it('refuses a wrong password, what is signed, protected already, or not at all', async () => {
    const plain = await pdf();
    const locked = await run('protect', 'pdf', plain);
    await expect(run('unprotect', 'pdf', locked, 'faux')).rejects.toMatchObject(
      refusal('wrong-password'),
    );
    await expect(run('protect', 'pdf', locked)).rejects.toMatchObject(refusal('already-protected'));
    await expect(run('unprotect', 'pdf', plain)).rejects.toMatchObject(refusal('not-protected'));
    const signed = Buffer.concat([plain, Buffer.from('\n%/ByteRange [0 1 2 3]')]);
    await expect(run('protect', 'pdf', signed)).rejects.toMatchObject(refusal('signed-document'));
  });
});

/** Un PDF écrit à la main, objet par objet : ce qu'aucune bibliothèque ne produit d'elle-même. */
function rawPdf(objects: readonly string[]): Buffer {
  let text = '%PDF-1.7\n';
  const at = objects.map((object, i) => {
    const offset = text.length;
    text += `${String(i + 1)} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const size = String(objects.length + 1);
  const start = String(text.length);
  text += `xref\n0 ${size}\n0000000000 65535 f \n${at.join('')}`;
  text += `trailer\n<</Size ${size}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}
const PAGES = '<</Type/Pages/Kids[3 0 R]/Count 1>>';
const page = (more = '') =>
  `<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Resources<<>>${more}>>`;
const stream = (dict: string, content: string) =>
  `<<${dict}/Length ${String(content.length)}>>stream\n${content}\nendstream`;

async function details(bytes: Uint8Array, password?: string) {
  const task = getDocument({
    data: Uint8Array.from(bytes),
    verbosity: 0,
    ...(password === undefined ? {} : { password }),
  });
  try {
    const document = await task.promise;
    const { info } = await document.getMetadata();
    const notes = (await (await document.getPage(1)).getAnnotations()) as {
      contentsObj?: { str: string };
    }[];
    return {
      language: (info as { Language?: string }).Language,
      notes: notes.map((n) => n.contentsObj?.str),
    };
  } finally {
    await task.destroy();
  }
}

describe('a PDF made elsewhere', () => {
  it('leaves nothing readable, and loses nothing: notes, language, backslashes and brackets', async () => {
    const plain = rawPdf([
      '<</Type/Catalog/Pages 2 0 R/Lang(fr-FR)>>',
      PAGES,
      page(
        '/Annots[<</Type/Annot/Subtype/Text/Rect[0 0 9 9]/Contents(CONFIDENTIEL C:\\\\temp a\\) puce \\()>>]',
      ),
    ]);
    const content = await details(plain);
    expect(content).toEqual({
      language: 'fr-FR',
      notes: ['CONFIDENTIEL C:\\temp a) puce ('],
    });
    const locked = await run('protect', 'pdf', plain);
    expect(locked.includes('CONFIDENTIEL')).toBe(false);
    expect(locked.includes('fr-FR')).toBe(false);
    expect(await details(locked, PASSWORD)).toEqual(content);
    expect(await details(await run('unprotect', 'pdf', locked))).toEqual(content);
  });

  it('accepts a PDF/A, as invoices and archives use', async () => {
    const xmp =
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>2</pdfaid:part></rdf:Description></rdf:RDF></x:xmpmeta>';
    const plain = rawPdf([
      '<</Type/Catalog/Pages 2 0 R/Metadata 4 0 R>>',
      PAGES,
      page(),
      stream('/Type/Metadata/Subtype/XML', xmp),
    ]);
    const locked = await run('protect', 'pdf', plain);
    expect(locked.includes('pdfaid')).toBe(false);
    expect((await run('unprotect', 'pdf', locked)).includes('pdfaid:part')).toBe(true);
  });

  it('says that one which only limits printing opens without a password', async () => {
    const document = await PDFDocument.create();
    document.addPage();
    document.encrypt({ ownerPassword: 'celui de la banque', userPassword: '' });
    const limited = await document.save();
    await expect(run('unprotect', 'pdf', limited)).rejects.toMatchObject(refusal('not-protected'));
    await expect(run('protect', 'pdf', limited)).rejects.toMatchObject(
      refusal('already-protected'),
    );
  });

  it('is never unfolded in the memory of the server', async () => {
    const big = deflateSync(Buffer.alloc(200 * 2 ** 20, 0x20)).toString('latin1');
    const bomb = rawPdf([
      '<</Type/Catalog/Pages 2 0 R>>',
      PAGES,
      page('/Contents 4 0 R'),
      stream('/Filter/FlateDecode', big),
      stream('/Type/ObjStm/N 1/First 5/Filter/FlateDecode', big),
    ]);
    const before = process.memoryUsage().rss;
    let peak = before;
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    const locked = await run('protect', 'pdf', bomb).finally(() => {
      clearInterval(watch);
    });
    expect(locked.length).toBeLessThan(2 * bomb.length);
    expect(peak - before).toBeLessThan(60 * 2 ** 20);
  });

  it('is refused when damaged: its copy would miss pages without saying so', async () => {
    const whole = Buffer.from(await pdf(6));
    await expect(run('protect', 'pdf', whole.subarray(0, whole.length / 2))).rejects.toMatchObject(
      refusal('broken-document'),
    );
  });

  it('tells a wrong password from a damaged file, whatever qpdf has to say before', async () => {
    const kids = Array.from({ length: 200 }, (_, i) => `${String(i + 3)} 0 R`).join(' ');
    // Une page sans `/Resources` : un avertissement chacune, rien de perdu.
    const plain = rawPdf([
      '<</Type/Catalog/Pages 2 0 R>>',
      `<</Type/Pages/Kids[${kids}]/Count 200>>`,
      ...Array.from({ length: 200 }, () => '<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>'),
    ]);
    const locked = await run('protect', 'pdf', plain);
    await expect(run('unprotect', 'pdf', locked, 'faux')).rejects.toMatchObject(
      refusal('wrong-password'),
    );
    expect((await readPdf(await run('unprotect', 'pdf', locked))).text).toHaveLength(200);
  });

  it('never makes a copy too large to be opened here again', async () => {
    const objects = Array.from({ length: 30_000 }, (_, i) => {
      const notes = '/A(a)/B(b)/C(c)/D(d)/E(e)/F(f)';
      return i === 0
        ? `<</K[${Array.from({ length: 29_999 }, (__, n) => `${String(n + 5)} 0 R`).join(' ')}]>>`
        : `<<${notes}>>`;
    });
    const filler = MAX_PROTECTABLE_BYTES - 3_200_000;
    const plain = rawPdf([
      '<</Type/Catalog/Pages 2 0 R/Notes 4 0 R/Big 30004 0 R>>',
      PAGES,
      page(),
      ...objects,
      stream('', randomBytes(filler).toString('latin1')),
    ]);
    expect(plain.length).toBeLessThan(MAX_PROTECTABLE_BYTES);
    // La taille seule : afficher 26 Mio après un échec tuerait le test.
    const size = run('protect', 'pdf', plain).then((copy) => copy.length);
    await expect(size).rejects.toMatchObject(refusal('too-complex'));
  });

  it('cannot slip options in through its password', async () => {
    const plain = await pdf(1);
    await expect(run('protect', 'pdf', plain, 'long mot de passe\n--bits=40')).rejects.toThrow();
  });
});

describe.each(['docx', 'xlsx', 'pptx'])('a %s document', (format) => {
  it('comes back byte for byte, with its password only', async () => {
    const plain = await template(format);
    const locked = await run('protect', 'office', plain);
    expect(locked.subarray(0, 4)).toEqual(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    await expect(run('unprotect', 'office', locked, 'faux')).rejects.toMatchObject(
      refusal('wrong-password'),
    );
    expect((await run('unprotect', 'office', locked)).equals(plain)).toBe(true);
    await expect(run('protect', 'office', locked)).rejects.toMatchObject(
      refusal('already-protected'),
    );
    await expect(run('unprotect', 'office', plain)).rejects.toMatchObject(refusal('not-protected'));
  });
});

it('opens a password typed on a keyboard that splits its accents', async () => {
  const locked = await run('protect', 'office', await template('docx'));
  await expect(
    run('unprotect', 'office', locked, PASSWORD.normalize('NFD')),
  ).resolves.toBeInstanceOf(Buffer);
});

it('reads the older encryption of Office 2007', async () => {
  const plain = await template('docx');
  const old = officeCrypto.encrypt(plain, { password: PASSWORD, type: 'standard' });
  expect((await run('unprotect', 'office', old)).equals(plain)).toBe(true);
});

describe('a hostile or damaged document', () => {
  it('is refused, without stopping the server', async () => {
    const pdfBytes = Buffer.from(await pdf());
    const locked = await run('protect', 'office', await template('docx'));
    const lockedPdf = await run('protect', 'pdf', pdfBytes);
    const cases: [CipherOrder['action'], ProtectableKind, Uint8Array][] = [
      ['protect', 'pdf', randomBytes(5_000)],
      ['protect', 'pdf', Buffer.alloc(0)],
      ['protect', 'pdf', Buffer.from('%PDF-1.7\n')],
      ['protect', 'office', randomBytes(5_000)],
      ['protect', 'office', pdfBytes],
      ['unprotect', 'office', locked.subarray(0, locked.length / 2)],
      ['unprotect', 'pdf', lockedPdf.subarray(0, lockedPdf.length - 400)],
    ];
    for (const [action, kind, bytes] of cases) {
      await expect(run(action, kind, bytes)).rejects.toBeInstanceOf(DocumentCipherError);
    }
  });

  it('is given up after a while, or when asked to', async () => {
    const plain = await template('docx');
    const order = () => ({
      action: 'protect' as const,
      kind: 'office' as const,
      bytes: Uint8Array.from(plain),
      password: PASSWORD,
    });
    const pdfOrder = { ...order(), kind: 'pdf' as const };
    const document = await pdf(1);
    for (const make of [order, () => ({ ...pdfOrder, bytes: Uint8Array.from(document) })]) {
      // Trop long n'est pas abîmé.
      await expect(runCipher(make(), { timeoutMs: 1 })).rejects.toMatchObject(
        refusal('too-complex'),
      );
      const stop = new AbortController();
      const running = runCipher(make(), { signal: stop.signal });
      stop.abort(new Error('annulé'));
      await expect(running).rejects.toThrow('annulé');
    }
  });

  it('leaves no copy on the disk', () => {
    const left = readdirSync(tmpdir()).filter((name) =>
      name.startsWith(`${TEMPORARY_PREFIX}${String(process.pid)}-`),
    );
    expect(left).toEqual([]);
  });
});
