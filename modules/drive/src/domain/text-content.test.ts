import { describe, expect, it } from 'vitest';
import { decodeContent, encodeContent, encodedSize } from './text-content.ts';

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : Buffer.from(p))));
const BOM = [0xef, 0xbb, 0xbf];
const utf16 = (text: string, big = false) => {
  const body = Buffer.from(`\ufeff${text}`, 'utf16le');
  return big ? body.swap16() : body;
};

describe('a text file read, then written back', () => {
  it.each([
    ['empty', bytes('')],
    ['plain', bytes('été\nfin')],
    ['with a last line end', bytes('a\nb\n')],
    ['Windows lines', bytes('a\r\nb\r\n')],
    ['old Mac lines', bytes('a\rb\r')],
    ['a mark at the start, as Excel wants', bytes(BOM, 'a;b\r\n')],
    ['emoji and invisible characters', bytes('👩‍👩‍👧 \u202e\u200b\t\f\u001b[0m\n')],
    ['only a mark', bytes(BOM)],
  ])('gives the same bytes: %s', (_, original) => {
    const read = decodeContent(original, 'txt');
    expect(read).toMatchObject({ damaged: false, convertedFrom: null, mixedLineEndings: false });
    expect(read?.text).not.toContain('\r');
    expect(read && Buffer.from(encodeContent(read.text, read.format) ?? [])).toEqual(original);
  });

  it.each([
    ['utf-16le', utf16('é\r\nb')],
    ['utf-16be', utf16('é\r\nb', true)],
  ] as const)('turns %s into UTF-8, and keeps a mark', (convertedFrom, original) => {
    const read = decodeContent(original, 'txt');
    expect(read).toMatchObject({
      text: 'é\nb',
      convertedFrom,
      format: { bom: true, lineEnding: 'crlf' },
    });
  });

  it('turns the old Windows encoding into UTF-8, with a mark for a table that Excel will open', () => {
    const old = bytes([0xe9, 0x3b, 0x80]);
    expect(decodeContent(old, 'txt')).toMatchObject({
      ...{ text: 'é;€', convertedFrom: 'windows-1252', damaged: false },
      format: { bom: false, lineEnding: 'lf' },
    });
    expect(decodeContent(old, 'csv')?.format.bom).toBe(true);
  });

  it('keeps the line end most used, and says that they were mixed', () => {
    const read = decodeContent(bytes('a\r\nb\r\nc\nd'), 'txt');
    expect(read).toMatchObject({
      text: 'a\nb\nc\nd',
      mixedLineEndings: true,
      format: { lineEnding: 'crlf' },
    });
  });

  it('says that a text is damaged: writing it back would lose bytes', () => {
    expect(decodeContent(bytes('été à Noël ', [0xff], ' fin'), 'txt')?.damaged).toBe(true);
  });

  it('is damaged, not of another encoding, once it starts with the mark of UTF-8', () => {
    expect(decodeContent(bytes(BOM, 'ab', [0xff]), 'txt')).toMatchObject({
      ...{ text: 'ab\ufffd', damaged: true, convertedFrom: null },
    });
  });

  it('drops the end mark of old DOS files', () => {
    expect(decodeContent(bytes('fin\r\n', [0x1a]), 'txt')?.text).toBe('fin\n');
  });

  it.each([
    ['a ZIP archive, so a Word document', bytes('PK\u0003\u0004', [0, 0, 8, 0])],
    ['an image', bytes([0x89], 'PNG\r\n', [0x1a, 0x0a, 0, 0, 0, 13])],
    ['a PDF', bytes('%PDF-1.7\n%', [0xe2, 0xe3, 0xcf, 0xd3], '\n1 0 obj')],
  ])('is not a text: %s', (_, original) => {
    expect(decodeContent(original, 'txt')).toBeNull();
  });
});

describe('what is typed', () => {
  it('is refused when the file would no more be a text', () => {
    const format = { bom: false, lineEnding: 'lf' } as const;
    expect(encodeContent('a\0b', format)).toBeNull();
    expect(encodeContent('%PDF-1.7\n', format)).toBeNull();
  });

  it('is refused with half an emoji: it would be written as something else', () => {
    expect(encodeContent('a\ud83d', { bom: false, lineEnding: 'lf' })).toBeNull();
  });

  it.each([
    ['é\n\n', { bom: true, lineEnding: 'crlf' }],
    ['€👩\nb', { bom: false, lineEnding: 'cr' }],
    ['', { bom: false, lineEnding: 'lf' }],
  ] as const)('has the size announced (%j)', (text, format) => {
    expect(encodedSize(text, format)).toBe(encodeContent(text, format)?.length);
  });

  it('gets one kind of line end, whatever was pasted', () => {
    const written = encodeContent('a\r\nb\rc\n', { bom: false, lineEnding: 'crlf' });
    expect(Buffer.from(written ?? []).toString()).toBe('a\r\nb\r\nc\r\n');
  });
});
