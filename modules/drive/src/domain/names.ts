// Noms de fichiers et de dossiers (D-44) : compatibles Windows, macOS et Linux, comparés sans casse.

export type NameRule = 'length' | 'character' | 'reserved' | 'trailing';

export class InvalidNameError extends Error {
  readonly rule: NameRule;

  constructor(rule: NameRule) {
    super(`Nom refusé (${rule})`);
    this.name = 'InvalidNameError';
    this.rule = rule;
  }
}

const MAX_UTF16_UNITS = 255;
// Interdits par Windows, les caractères de contrôle (C0, DEL, C1) et les contrôles bidirectionnels
// qui inversent l'affichage (« facture\u202Efdp.exe »). LRM et RLM restent permis (arabe, hébreu).
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
// En mode Unicode, seul un surrogate isolé est vu comme un point de code de la catégorie Cs.
const LONE_SURROGATE = /\p{Cs}/u;
// Noms de périphériques Windows, avec ou sans extension.
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Nom normalisé (NFC) et clé d'unicité (NFC en minuscules). Lève InvalidNameError. */
export function normalizeName(raw: string): { name: string; key: string } {
  // Un surrogate isolé ferait échouer Postgres (500) ou deviendrait U+FFFD.
  if (LONE_SURROGATE.test(raw)) throw new InvalidNameError('character');
  const name = raw.normalize('NFC');
  if (name.length === 0 || name.length > MAX_UTF16_UNITS) throw new InvalidNameError('length');
  if (FORBIDDEN.test(name)) throw new InvalidNameError('character');
  if (name === '.' || name === '..' || DEVICE.test(name)) throw new InvalidNameError('reserved');
  if (name.endsWith('.') || name.endsWith(' ')) throw new InvalidNameError('trailing');
  return { name, key: name.toLowerCase() };
}

/**
 * Nom donné à un élément restauré dont le nom est pris : `rapport (2).pdf`, `Photos (2)`. La base est
 * raccourcie (par caractères entiers) pour rester sous 255 unités UTF-16.
 */
export function withCopySuffix(name: string, n: number, kind: 'folder' | 'file'): string {
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const tail = ` (${String(n)})${ext}`;
  const chars = Array.from(base);
  while (chars.join('').length + tail.length > MAX_UTF16_UNITS) chars.pop();
  return `${chars.join('')}${tail}`;
}
