import { describe, expect, it } from 'vitest';
import { CORPUS_ROOTS, corpusFiles, scanCorpus } from './corpus.ts';

describe('scanCorpus', () => {
  const files = ['a.docx', 'b.pdf', 'c.zip'];

  it('reports nothing when every file is clean', async () => {
    expect(await scanCorpus(files, () => Promise.resolve('stream: OK'))).toEqual([]);
  });

  it('reports every detection with its signature name', async () => {
    const scan = (file: string) =>
      Promise.resolve(file === 'b.pdf' ? 'stream: Win.Test.Fake-1 FOUND' : 'stream: OK');
    expect(await scanCorpus(files, scan)).toEqual([
      { file: 'b.pdf', reply: 'stream: Win.Test.Fake-1 FOUND' },
    ]);
  });

  it('treats an error or a heuristic alert as a failure, never as clean', async () => {
    const replies: Record<string, string> = {
      'a.docx': 'INSTREAM size limit exceeded. ERROR',
      'b.pdf': 'stream: Heuristics.Encrypted.PDF FOUND',
      'c.zip': 'stream: OK',
    };
    const found = await scanCorpus(files, (file) => Promise.resolve(replies[file] ?? ''));
    expect(found.map((f) => f.file)).toEqual(['a.docx', 'b.pdf']);
  });
});

describe('corpusFiles', () => {
  it('lists the tracked files of the corpus roots, with the antivirus ones', () => {
    const files = corpusFiles();
    expect(files.length).toBeGreaterThan(10);
    expect(files.every((f) => CORPUS_ROOTS.some((root) => f.startsWith(root)))).toBe(true);
    expect(files).toContain('tools/compat/antivirus/make-archives.py');
  });

  it.each(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'pdf'])(
    'covers at least one .%s document',
    (extension) => {
      expect(corpusFiles().some((f) => f.endsWith(`.${extension}`))).toBe(true);
    },
  );
});
