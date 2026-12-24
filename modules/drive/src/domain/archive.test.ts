// Contenu d'une archive : chemins sûrs, sans doublon, dossiers avant leur contenu.
import { describe, expect, it } from 'vitest';
import { type ArchiveNode, archiveEntries, archiveName, freeName } from './archive.ts';
import { ArchiveTooLargeError } from './errors.ts';
import { InvalidNameError } from './names.ts';

const folder = (nodeId: string, parentId: string, name: string): ArchiveNode => ({
  nodeId,
  parentId,
  kind: 'folder',
  name,
});
const file = (nodeId: string, parentId: string, name: string): ArchiveNode => ({
  nodeId,
  parentId,
  kind: 'file',
  name,
});
const paths = (selected: string[], nodes: ArchiveNode[]) =>
  archiveEntries(selected, nodes).map((e) => e.path);

describe('archiveEntries', () => {
  it('puts each folder before what it holds, empty ones included, in name order', () => {
    const nodes = [
      file('b', 'p', 'b.txt'),
      file('a', 'p', 'a.txt'),
      folder('p', 'root', 'Projet'),
      folder('v', 'p', 'Vide'),
      file('n', 's', 'n.txt'),
      folder('s', 'p', 'Sous'),
    ];
    expect(paths(['p'], nodes)).toEqual([
      'Projet',
      'Projet/a.txt',
      'Projet/b.txt',
      'Projet/Sous',
      'Projet/Sous/n.txt',
      'Projet/Vide',
    ]);
  });

  it('keeps every selected item when two of them share a name, whatever the case', () => {
    const nodes = [
      file('1', 'x', 'note.txt'),
      file('2', 'y', 'Note.txt'),
      file('3', 'z', 'note (2).txt'),
      folder('4', 'x', 'Photos'),
      folder('5', 'y', 'photos'),
      file('6', '5', 'plage.jpg'),
    ];
    expect(paths(['1', '2', '3', '4', '5'], nodes)).toEqual([
      'note.txt',
      'Note (3).txt',
      'note (2).txt',
      'Photos',
      'photos (2)',
      'photos (2)/plage.jpg',
    ]);
  });

  it.each(['..', '../x', '/etc', 'a\\b', 'C:x'])('never writes the path %s', (name) => {
    expect(() => paths(['1'], [file('1', 'root', name)])).toThrow(InvalidNameError);
    expect(() => paths(['d'], [folder('d', 'root', 'd'), file('1', 'd', name)])).toThrow(
      InvalidNameError,
    );
  });
});

describe('archiveEntries: cost', () => {
  it('refuses paths that would fill the memory, before writing them', () => {
    // 62 dossiers imbriqués aux noms de 255 idéogrammes, puis des milliers de dossiers vides au fond.
    const deep = Array.from({ length: 62 }, (_, i) =>
      folder(`d${String(i)}`, i === 0 ? 'root' : `d${String(i - 1)}`, '字'.repeat(255)),
    );
    const leaves = Array.from({ length: 9_900 }, (_, i) =>
      folder(`l${String(i)}`, 'd61', `f${String(i)}`),
    );
    expect(() => archiveEntries(['d0'], [...deep, ...leaves])).toThrow(ArchiveTooLargeError);
    // Le même nombre d'éléments, à des profondeurs et des noms ordinaires, passe.
    const plain = leaves.map((l) => ({ ...l, parentId: 'p' }));
    expect(archiveEntries(['p'], [folder('p', 'root', 'Projet'), ...plain])).toHaveLength(9_901);
  });
});

describe('archiveName', () => {
  it('is the name of the only item, else of the folder they come from, else a plain one', () => {
    expect(archiveName(['Photos'], 'Vacances')).toBe('Photos.zip');
    expect(archiveName(['a.txt'], null)).toBe('a.txt.zip');
    expect(archiveName(['a', 'b'], 'Vacances')).toBe('Vacances.zip');
    expect(archiveName(['a', 'b'], null)).toBe('archive.zip');
  });

  it('stays a valid name', () => {
    expect(archiveName([`${'a'.repeat(250)}.pdf`], null)).toBe(`${'a'.repeat(250)}.zip`);
  });
});

describe('freeName', () => {
  it('avoids the names already at the top of the archive', () => {
    expect(freeName('absents.txt', ['a', 'b/absents.txt'])).toBe('absents.txt');
    expect(freeName('absents.txt', ['Absents.txt', 'absents (2).txt'])).toBe('absents (3).txt');
  });
});
