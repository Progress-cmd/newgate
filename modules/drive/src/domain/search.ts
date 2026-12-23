// Texte cherché dans les noms (D-102). Pur : sans I/O.

export const MAX_SEARCH_LENGTH = 100;
export const MAX_SEARCH_WORDS = 8;

// Un surrogate isolé et U+0000 feraient échouer Postgres ; aucun nom n'en contient (D-44).
const UNREADABLE = /[\p{Cs}\0]/u;

/**
 * Mots cherchés, sans casse ni accents : même calcul que la colonne `search_key` (0009_browse.sql). null si le texte
 * est vide, trop long, ou contient trop de mots ou un caractère illisible.
 */
export function searchWords(q: string): string[] | null {
  if (q.length > MAX_SEARCH_LENGTH || UNREADABLE.test(q)) return null;
  const folded = q
    .normalize('NFC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replaceAll('ς', 'σ');
  const words = [...new Set(folded.split(/\s+/).filter((w) => w !== ''))];
  return words.length === 0 || words.length > MAX_SEARCH_WORDS ? null : words;
}
