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
// Interdits par Windows, plus les caractères de contrôle.
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/;
// Noms de périphériques Windows, avec ou sans extension.
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Nom normalisé (NFC) et clé d'unicité (NFC en minuscules). Lève InvalidNameError. */
export function normalizeName(raw: string): { name: string; key: string } {
  const name = raw.normalize('NFC');
  if (name.length === 0 || name.length > MAX_UTF16_UNITS) throw new InvalidNameError('length');
  if (FORBIDDEN.test(name)) throw new InvalidNameError('character');
  if (name === '.' || name === '..' || DEVICE.test(name)) throw new InvalidNameError('reserved');
  if (name.endsWith('.') || name.endsWith(' ')) throw new InvalidNameError('trailing');
  return { name, key: name.toLowerCase() };
}
