import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { degrees, PDFDocument } from '@cantoo/pdf-lib';
import officeCrypto from 'officecrypto-tool';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import type { ProtectableKind } from '../domain/protection.ts';
import { type CipherOrder, DocumentCipherError, runCipher } from './document-cipher.ts';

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
    await expect(runCipher(order(), { timeoutMs: 5 })).rejects.toBeInstanceOf(DocumentCipherError);
    const stop = new AbortController();
    const running = runCipher(order(), { signal: stop.signal });
    stop.abort(new Error('annulé'));
    await expect(running).rejects.toThrow('annulé');
  });
});
