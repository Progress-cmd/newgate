import { describe, expect, it } from 'vitest';
import { createSuffixer, InvalidNameError, normalizeName, withCopySuffix } from './names.ts';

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
    ['a\uD800', 'character'],
    ['\uDC00b', 'character'],
    ['a\u007Fb', 'character'],
    ['a\u0085b', 'character'],
    ['a\u009Fb', 'character'],
    ['facture\u202Efdp.exe', 'character'],
    ['a\u202Ab', 'character'],
    ['a\u2066b', 'character'],
    ['a\u2069b', 'character'],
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
    'שלום\u200F.txt',
    '😀'.repeat(127),
  ])('accepts %j', (raw) => {
    expect(normalizeName(raw).name).toBe(raw.normalize('NFC'));
  });

  it('counts the 255 limit in UTF-16 code units', () => {
    expect(() => normalizeName('😀'.repeat(128))).toThrow(InvalidNameError);
  });
});

describe('withCopySuffix', () => {
  it('puts the number before the extension of a file', () => {
    expect(withCopySuffix('rapport.pdf', 2, 'file')).toBe('rapport (2).pdf');
    expect(withCopySuffix('archive.tar.gz', 3, 'file')).toBe('archive.tar (3).gz');
  });

  it('appends the number to a folder, or to a file without extension', () => {
    expect(withCopySuffix('photos.2024', 2, 'folder')).toBe('photos.2024 (2)');
    expect(withCopySuffix('LISEZMOI', 2, 'file')).toBe('LISEZMOI (2)');
    expect(withCopySuffix('.bashrc', 2, 'file')).toBe('.bashrc (2)');
  });

  it('shortens the base so the result stays a valid name', () => {
    const long = `${'é'.repeat(200)}${'😀'.repeat(26)}.txt`;
    const result = withCopySuffix(long, 12, 'file');
    expect(result.endsWith(' (12).txt')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(255);
    expect(normalizeName(result).name).toBe(result);
  });

  it('still ends when the extension alone fills the name', () => {
    const result = withCopySuffix(`a.${'b'.repeat(253)}`, 2, 'file');
    expect(result).toBe(`a.${'b'.repeat(249)} (2)`);
    expect(normalizeName(result).name).toBe(result);
  });
});

describe('createSuffixer', () => {
  it('gives the first free name, in the case of the original', () => {
    const suffix = createSuffixer();
    const taken = new Set(['a.txt', 'a (2).txt']);
    const free = suffix('A.txt', 'file', (key) => taken.has(key));
    expect(free).toEqual({ name: 'A (3).txt', key: 'a (3).txt' });
  });

  it('starts again in another folder', () => {
    const suffix = createSuffixer();
    expect(suffix('a', 'folder', () => false, '1').name).toBe('a (2)');
    expect(suffix('a', 'folder', () => false, '1').name).toBe('a (3)');
    expect(suffix('a', 'folder', () => false, '2').name).toBe('a (2)');
  });
});
