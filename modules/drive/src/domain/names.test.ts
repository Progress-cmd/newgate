import { describe, expect, it } from 'vitest';
import { InvalidNameError, normalizeName } from './names.ts';

describe('normalizeName', () => {
  it('normalizes to NFC (macOS sends NFD)', () => {
    expect(normalizeName('Café.txt')).toEqual({ name: 'Café.txt', key: 'café.txt' });
  });

  it('gives the same key regardless of case and normalization', () => {
    expect(normalizeName('Rapport.DOCX').key).toBe(normalizeName('rapport.docx').key);
    expect(normalizeName('Été').key).toBe(normalizeName('été').key);
  });

  it.each([
    ['', 'length'],
    ['a'.repeat(256), 'length'],
    ['a/b', 'character'],
    ['a\\b', 'character'],
    ['a:b', 'character'],
    ['a*b', 'character'],
    ['a?b', 'character'],
    ['a"b', 'character'],
    ['a<b', 'character'],
    ['a>b', 'character'],
    ['a|b', 'character'],
    ['a\u0007b', 'character'],
    ['a\u0000', 'character'],
    ['.', 'reserved'],
    ['..', 'reserved'],
    ['a.', 'trailing'],
    ['a ', 'trailing'],
    ['CON', 'reserved'],
    ['con.txt', 'reserved'],
    ['Nul.tar.gz', 'reserved'],
    ['COM1', 'reserved'],
    ['lpt9.doc', 'reserved'],
    ['com¹', 'reserved'],
    ['LPT³.txt', 'reserved'],
    ['COM0', 'reserved'],
  ] as const)('refuses %j (%s)', (raw, rule) => {
    expect(() => normalizeName(raw)).toThrow(InvalidNameError);
    try {
      normalizeName(raw);
    } catch (error) {
      expect((error as InvalidNameError).rule).toBe(rule);
    }
  });

  it.each([
    'a'.repeat(255),
    'CONSOLE.txt',
    'com10',
    'Café ☕.pdf',
    '.bashrc',
    'a.b.c',
    '😀'.repeat(127),
  ])('accepts %j', (raw) => {
    expect(normalizeName(raw).name).toBe(raw.normalize('NFC'));
  });

  it('counts the 255 limit in UTF-16 code units', () => {
    expect(() => normalizeName('😀'.repeat(128))).toThrow(InvalidNameError);
  });
});
