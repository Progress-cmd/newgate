import { describe, expect, it } from 'vitest';
import { ArchiveTooLargeError } from './errors.ts';
import { type ListedEntry, planExtraction, UnsafeArchiveError } from './extraction.ts';

let offset = 0;
const entry = (path: string, over: Partial<ListedEntry> = {}): ListedEntry => {
  const listed = {
    path,
    kind: path.endsWith('/') ? ('folder' as const) : ('file' as const),
    sizeBytes: 10,
    compressedBytes: 10,
    offset,
    supported: true,
    ...over,
  };
  offset += 200;
  return listed;
};
const LIMITS = { maxEntries: 100, maxBytes: 10_000, maxFileBytes: 1_000, maxDepth: 5 };
const plan = (entries: ListedEntry[], limits: Partial<typeof LIMITS> = {}) =>
  planExtraction(entries, { ...LIMITS, ...limits });
const paths = (entries: ListedEntry[]) => {
  const { folders, files } = plan(entries);
  return { folders: folders.map((f) => f.path), files: files.map((f) => f.path) };
};

describe('planExtraction', () => {
  it('creates every folder before its content, those the archive does not list included', () => {
    expect(paths([entry('a/b/c.txt'), entry('vide/'), entry('d.txt')])).toEqual({
      folders: ['a', 'a/b', 'vide'],
      files: ['a/b/c.txt', 'd.txt'],
    });
  });

  it('points each file to its entry and to its folder', () => {
    const { folders, files } = plan([entry('a/'), entry('a/x.txt'), entry('y.txt')]);
    expect(folders).toEqual([{ path: 'a', name: 'a', key: 'a', parent: null }]);
    expect(files).toMatchObject([
      { entry: 1, parent: 'a', name: 'x.txt', key: 'x.txt', sizeBytes: 10 },
      { entry: 2, parent: null, name: 'y.txt', key: 'y.txt', sizeBytes: 10 },
    ]);
  });

  it('does not repeat the only folder an archive holds', () => {
    expect(paths([entry('Photos/'), entry('Photos/été/1.jpg'), entry('Photos/2.jpg')])).toEqual({
      folders: ['été'],
      files: ['été/1.jpg', '2.jpg'],
    });
    expect(paths([entry('Vide/')])).toEqual({ folders: [], files: [] });
  });

  it.each([
    ['../x'],
    ['a/../../x'],
    ['a/..'],
    ['..\\x'],
    ['a\\..\\..\\x'],
    ['/etc/passwd'],
    ['\\\\serveur\\x'],
    ['C:\\Windows\\x'],
    ['c:x'],
  ])('refuses the whole archive when an entry leaves its folder: %s', (path) => {
    expect(() => plan([entry('ok.txt'), entry(path)])).toThrow(UnsafeArchiveError);
  });

  it('refuses entries that share bytes, in any order', () => {
    const at = (o: number) => ({ offset: o, compressedBytes: 100 });
    expect(() => plan([entry('a', at(0)), entry('b', at(0))])).toThrow(UnsafeArchiveError);
    expect(() => plan([entry('b', at(120)), entry('a', at(0))])).toThrow(UnsafeArchiveError);
    // 30 octets d'en-tête, au moins, entre deux contenus.
    expect(() => plan([entry('a', at(0)), entry('b', at(131))])).not.toThrow();
  });

  it('reads Windows separators, and drops empty and « . » segments', () => {
    expect(paths([entry('a\\b.txt'), entry('./c//d.txt')])).toEqual({
      folders: ['a', 'c'],
      files: ['a/b.txt', 'c/d.txt'],
    });
  });

  it('leaves out what macOS adds, without a word', () => {
    const done = plan([entry('x/a.txt'), entry('__MACOSX/x/._a.txt'), entry('x/.DS_Store')]);
    expect(done.files.map((f) => f.path)).toEqual(['a.txt']);
    expect(done.skipped).toEqual([]);
  });

  it('leaves out links, unknown methods, large files and forbidden names, and says so', () => {
    const { files, skipped } = plan([
      entry('lien', { kind: 'other' }),
      entry('rare.txt', { supported: false }),
      entry('gros.bin', { sizeBytes: 1_001 }),
      entry('con'),
      entry('nom?/b.txt'),
      entry('1/2/3/4/5/6.txt'),
      entry('ok.txt'),
    ]);
    expect(files.map((f) => f.path)).toEqual(['ok.txt']);
    expect(skipped).toEqual([
      { path: 'lien', reason: 'link' },
      { path: 'rare.txt', reason: 'method' },
      { path: 'gros.bin', reason: 'too-large' },
      { path: 'con', reason: 'name' },
      { path: 'nom?/b.txt', reason: 'name' },
      { path: '1/2/3/4/5/6.txt', reason: 'depth' },
    ]);
  });

  it('suffixes a file whose name is taken, whatever the case, and merges folders', () => {
    expect(
      paths([entry('a.txt'), entry('A.txt'), entry('B/1'), entry('b/2'), entry('c'), entry('c/3')]),
    ).toEqual({
      folders: ['B', 'c'],
      files: ['a.txt', 'A (2).txt', 'B/1', 'B/2', 'c (2)', 'c/3'],
    });
  });

  it('never gives two files the same name when a suffixed name is already there', () => {
    expect(paths([entry('a.txt'), entry('a (2).txt'), entry('A.txt')]).files).toEqual([
      'a.txt',
      'a (2).txt',
      'A (3).txt',
    ]);
  });

  // Ces noms allongeaient la recherche du premier nom libre jusqu'à figer `core` plusieurs minutes.
  it.each([
    ['the same long name', () => 'x'.repeat(250)],
    [
      'long names that only differ by an end cut off',
      (i: number) => {
        const end = String(Math.floor(i / 2)).padStart(6, '0');
        return `${'x'.repeat(249)}${end}`;
      },
    ],
    ['short names', () => 'x'],
  ])('names 10,000 files without freezing the server: %s', (_, name) => {
    const count = 10_000;
    const entries = Array.from({ length: count }, (__, i) => entry(name(i)));
    const start = performance.now();
    const { files } = plan(entries, { maxEntries: count, maxBytes: 1e9 });
    expect(performance.now() - start).toBeLessThan(3_000);
    expect(new Set(files.map((f) => f.key)).size).toBe(count);
  });

  it('refuses too many entries, implied folders included, and too many bytes', () => {
    expect(() => plan([entry('a'), entry('b')], { maxEntries: 1 })).toThrow(ArchiveTooLargeError);
    expect(() => plan([entry('a/b/c'), entry('d')], { maxEntries: 3 })).toThrow(
      ArchiveTooLargeError,
    );
    expect(() => plan([entry('a'), entry('b')], { maxBytes: 19 })).toThrow(ArchiveTooLargeError);
    expect(plan([entry('a'), entry('b')], { maxBytes: 20 }).totalBytes).toBe(20);
  });
});
