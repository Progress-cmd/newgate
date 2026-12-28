import { describe, expect, it } from 'vitest';
import { decodeText } from './decode.ts';

const latin1 = (text: string) =>
  Uint8Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
const utf16 = (text: string, little: boolean) => {
  const view = new DataView(new ArrayBuffer(text.length * 2));
  for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i), little);
  return new Uint8Array(view.buffer);
};

describe('decodeText', () => {
  it.each<[string, Uint8Array, string]>([
    ['UTF-8', new TextEncoder().encode('œuvre été 🎉'), 'œuvre été 🎉'],
    ['UTF-8 with a mark', new TextEncoder().encode('\ufeffété'), 'été'],
    ['the old Windows encoding', latin1('D\xe9j\xe0 5 \x80, c\x9cur'), 'Déjà 5 €, cœur'],
    ['UTF-16', utf16('\ufeffété', true), 'été'],
    ['big-endian UTF-16', utf16('\ufeffété', false), 'été'],
    ['nothing', new Uint8Array(), ''],
  ])('reads %s', (_name, bytes, text) => {
    expect(decodeText(bytes)).toBe(text);
  });

  it('keeps the accents of a UTF-8 text where a few bytes are wrong', () => {
    const bytes = Uint8Array.from([...new TextEncoder().encode('été à œuvre '), 0xe9]);
    expect(decodeText(bytes)).toBe('été à œuvre \ufffd');
  });

  it('stays UTF-8 once it starts with its mark, as the server reads it', () => {
    expect(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, 0x61, 0x62, 0xff]))).toBe('ab\ufffd');
  });

  it('leaves out the mark that old DOS files end with', () => {
    expect(decodeText(latin1('fin\r\n\x1a'))).toBe('fin\r\n');
  });
});
