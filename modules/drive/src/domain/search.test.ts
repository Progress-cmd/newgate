import { describe, expect, it } from 'vitest';
import { searchWords } from './search.ts';

describe('searchWords', () => {
  it('folds case and accents, and splits on any space', () => {
    expect(searchWords(' Été\u00a0 2026\tŒuvre ')).toEqual(['ete', '2026', 'œuvre']);
    expect(searchWords('ΟΔΟΣ ς')).toEqual(['οδοσ', 'σ']);
    expect(searchWords('E\u0301TE\u0301')).toEqual(['ete']);
  });

  it('drops repeated words', () => {
    expect(searchWords('a A à')).toEqual(['a']);
  });

  it('refuses what holds no word, too many words, or a character no name can hold', () => {
    for (const q of [
      '',
      ' ',
      '\u0301',
      'a b c d e f g h i',
      'a\u0000b',
      '\ud800',
      'a'.repeat(101),
    ]) {
      expect(searchWords(q), JSON.stringify(q)).toBeNull();
    }
  });
});
