import { describe, expect, it } from 'vitest';
import { EDITABLE_FORMATS, extensionOf, hasZipSignature, replacement } from './office.ts';

describe('replacement (D-87)', () => {
  it.each([
    [true, false, false, 'replace'],
    [true, false, true, 'replace'],
    [true, true, false, 'replace'],
    [true, true, true, 'replace'],
    [false, false, false, 'archive'],
    [false, false, true, 'archive'],
    [false, true, true, 'replace'],
    [false, true, false, 'refuse'],
  ] as const)(
    'lock archived %s, token archived %s, written by the token %s: %s',
    (lockArchived, tokenArchived, writtenByToken, expected) => {
      expect(replacement({ lockArchived, tokenArchived, writtenByToken })).toBe(expected);
    },
  );
});

describe('editable formats', () => {
  it('reads the extension, ignoring case', () => {
    expect(['a.DOCX', 'a.b.odt', 'sans', '.docx', 'fin.'].map(extensionOf)).toEqual([
      'docx',
      'odt',
      '',
      '',
      '',
    ]);
  });

  it('requires a ZIP for every format, and excludes old formats and macros', () => {
    expect([...EDITABLE_FORMATS.keys()]).toEqual(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);
    expect([...EDITABLE_FORMATS.values()].every((f) => f.zip)).toBe(true);
  });

  it('recognizes the signature of a ZIP file', () => {
    expect(hasZipSignature(Buffer.from('PK\u0003\u0004suite'))).toBe(true);
    expect(hasZipSignature(Buffer.from('PK\u0003'))).toBe(false);
    expect(hasZipSignature(Buffer.from('PK\u0005\u0006'))).toBe(false);
  });
});
