import { describe, expect, it } from 'vitest';
import type { DriveNode } from '../../lib/api.ts';
import { insideRefusal, MAX_PROTECTABLE_BYTES, plainName, protectedName } from './protectable.ts';

const file = (name: string, patch: Partial<DriveNode> = {}) =>
  ({ kind: 'file', name, sizeBytes: 10, locked: false, macros: false, ...patch }) as DriveNode;

describe('a password inside the file', () => {
  it('is for one PDF or recent Office document, small enough, without one yet', () => {
    for (const name of ['a.pdf', 'a.DOCX', 'a.xlsx', 'a.pptx']) {
      expect(insideRefusal([file(name)])).toBeNull();
    }
    expect(insideRefusal([file('a.odt')])).toBe('type');
    expect(insideRefusal([file('a.pdf', { sizeBytes: MAX_PROTECTABLE_BYTES + 1 })])).toBe('size');
    expect(insideRefusal([file('a.pdf', { locked: true })])).toBe('locked');
    expect(insideRefusal([file('a', { kind: 'folder' })])).toBe('many');
    expect(insideRefusal([file('a.pdf'), file('b.pdf')])).toBe('many');
  });
});

describe('names of the copies', () => {
  it('says it is protected, and takes it back', () => {
    expect(protectedName('Contrat.final.docx', 'protégé')).toBe('Contrat.final (protégé).docx');
    expect(plainName('Contrat (protégé).docx', 'protégé', 'sans mot de passe')).toBe(
      'Contrat.docx',
    );
    expect(plainName('Contrat.docx', 'protégé', 'sans mot de passe')).toBe(
      'Contrat (sans mot de passe).docx',
    );
    // « (protégé).docx » seul ne laisserait pas de nom.
    expect(plainName(' (protégé).docx', 'protégé', 'x')).toBe(' (protégé) (x).docx');
  });

  it('stays within what the server accepts, without cutting a character in two', () => {
    const long = protectedName(`${'a'.repeat(239)}😀${'b'.repeat(9)}.docx`, 'protégé');
    expect(long.length).toBeLessThanOrEqual(255);
    expect(long.endsWith('a (protégé).docx')).toBe(true);
  });
});
