import { describe, expect, it } from 'vitest';
import { contentDisposition } from './content-disposition.ts';

function decodeExtended(header: string): string {
  const match = /filename\*=UTF-8''([^;]+)/.exec(header);
  if (match?.[1] === undefined) throw new Error('filename* absent');
  return decodeURIComponent(match[1]);
}

describe('contentDisposition', () => {
  it('always forces a download with an ASCII fallback and an RFC 8187 name', () => {
    const header = contentDisposition('Café "spécial"\r\n😀.docx');
    expect(header.startsWith('attachment; filename="')).toBe(true);
    expect(header).not.toMatch(/[\r\n]/);
    expect(header).toMatch(/^[\x20-\x7e]+$/);
    expect(decodeExtended(header)).toBe('Café "spécial"\r\n😀.docx');
    const fallback = /filename="([^"]*)"/.exec(header)?.[1];
    expect(fallback).toBe('Caf_ _sp_cial____.docx');
  });

  it('keeps plain ASCII names as is', () => {
    expect(contentDisposition('report-2026.pdf')).toBe(
      `attachment; filename="report-2026.pdf"; filename*=UTF-8''report-2026.pdf`,
    );
  });

  it('encodes characters that RFC 8187 does not allow unescaped', () => {
    expect(decodeExtended(contentDisposition("a b'(c)*%.txt"))).toBe("a b'(c)*%.txt");
    expect(contentDisposition("a b'(c)*%.txt")).toContain(
      "filename*=UTF-8''a%20b%27%28c%29%2A%25.txt",
    );
  });
});
