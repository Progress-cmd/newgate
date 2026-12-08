import { describe, expect, it } from 'vitest';
import { readDroppedTree } from './read-dropped-tree.ts';

interface FakeEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (f: File) => void, ko: (e: Error) => void) => void;
  createReader?: () => {
    readEntries: (ok: (e: FakeEntry[]) => void, ko: (e: Error) => void) => void;
  };
}

const file = (name: string, content = 'x'): FakeEntry => ({
  isFile: true,
  isDirectory: false,
  name,
  file: (ok) => {
    ok(new File([content], name));
  },
});

/** Dossier dont le lecteur rend ses entrées par lots de 100, comme Chrome. */
function dir(name: string, children: FakeEntry[]): FakeEntry & { reads: number } {
  const entry = {
    isFile: false,
    isDirectory: true,
    name,
    reads: 0,
    createReader: () => {
      let offset = 0;
      return {
        readEntries: (ok: (e: FakeEntry[]) => void) => {
          entry.reads += 1;
          const batch = children.slice(offset, offset + 100);
          offset += batch.length;
          ok(batch);
        },
      };
    },
  };
  return entry;
}

const items = (...entries: FakeEntry[]) =>
  entries.map((e) => ({
    kind: 'file',
    webkitGetAsEntry: () => e,
  })) as unknown as DataTransferItem[];

describe('readDroppedTree', () => {
  it('reads every batch of a large folder', async () => {
    const big = dir(
      'Photos',
      Array.from({ length: 250 }, (_, i) => file(`p${String(i)}.jpg`)),
    );
    const tree = await readDroppedTree(items(big));
    expect(tree.files).toHaveLength(250);
    expect(big.reads).toBe(4);
    expect(tree.files[0]?.dir).toBe('Photos');
  });

  it('keeps empty folders and nested paths, parents first', async () => {
    const tree = await readDroppedTree(
      items(dir('A', [dir('B', [file('c.txt')]), dir('Vide', [])]), file('racine.txt')),
    );
    expect(tree.folders).toEqual(['A', 'A/B', 'A/Vide']);
    expect(tree.files.map((f) => [f.dir, f.file.name])).toEqual([
      ['A/B', 'c.txt'],
      ['', 'racine.txt'],
    ]);
  });

  it('normalizes NFD names (macOS) to NFC', async () => {
    const tree = await readDroppedTree(items(dir('Été', [file('résumé.txt')])));
    expect(tree.folders).toEqual(['Été']);
    expect(tree.files[0]?.dir).toBe('Été');
    expect(tree.files[0]?.name).toBe('résumé.txt');
  });
});
