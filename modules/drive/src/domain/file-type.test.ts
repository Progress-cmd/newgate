import { describe, expect, it } from 'vitest';
import { FILE_TYPES, fileTypeOf } from './file-type.ts';

describe('fileTypeOf', () => {
  it.each([
    ['lettre.docx', 'document'],
    ['lettre.odt', 'document'],
    ['budget.xlsx', 'spreadsheet'],
    ['releve.csv', 'spreadsheet'],
    ['cours.pptx', 'presentation'],
    ['RAPPORT.PDF', 'pdf'],
    ['photo.JPeG', 'image'],
    ['notes.md', 'text'],
    ['archive.tar.gz', 'other'],
    ['sans extension', 'other'],
    ['.pdf', 'other'],
    ['pdf', 'other'],
  ])('%s → %s', (name, type) => {
    expect(fileTypeOf(name)).toBe(type);
  });

  it('lists every type once', () => {
    expect([...FILE_TYPES].sort()).toEqual(
      ['document', 'image', 'other', 'pdf', 'presentation', 'spreadsheet', 'text'].sort(),
    );
  });
});
