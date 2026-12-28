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

/** `base` suivie de `tail`, la base raccourcie (par caractères entiers) pour rester sous 255 unités UTF-16. */
export function shortened(base: string, tail: string): string {
  const chars = Array.from(base);
  let length = base.length + tail.length;
  if (length <= MAX_UTF16_UNITS) return `${base}${tail}`;
  // La coupe ne laisse ni point ni espace en suspens : « rapport..zip ».
  while (length > MAX_UTF16_UNITS || chars.at(-1) === '.' || chars.at(-1) === ' ') {
    const last = chars.pop();
    if (last === undefined) break;
    length -= last.length;
  }
  return `${chars.join('')}${tail}`;
}

/** Au-delà, ce qui suit le dernier point n'est pas une extension : le nom entier est raccourci. */
const MAX_EXTENSION = 100;

/** Nom donné à un élément restauré dont le nom est pris : `rapport (2).pdf`, `Photos (2)`. */
export function withCopySuffix(name: string, n: number, kind: 'folder' | 'file'): string {
  const dot = kind === 'file' ? name.lastIndexOf('.') : -1;
  const hasExtension = dot > 0 && name.length - dot <= MAX_EXTENSION;
  const [base, ext] = hasExtension ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  return shortened(base, ` (${String(n)})${ext}`);
}

/**
 * Premier nom suffixé libre, pour beaucoup de noms à la fois : chaque recherche reprend où la précédente s'est
 * arrêtée. Repartir de `(2)` coûterait le carré du nombre de noms, et figerait `core` sur une archive piégée.
 *
 * `isTaken` ne doit jamais rendre libre un nom qui ne l'était pas ; `scope` : dossier où le nom est cherché.
 */
export function createSuffixer() {
  const next = new Map<string, number>();
  return (
    name: string,
    kind: 'folder' | 'file',
    isTaken: (key: string) => boolean,
    scope = '',
  ): { name: string; key: string } => {
    // Un nom long est d'autant plus raccourci que le nombre a de chiffres : des noms différents finissent par
    // donner la même suite. Elle est donc reconnue à son premier nom, pour chaque nombre de chiffres.
    for (let first = 2, end = 10; ; first = end, end *= 10) {
      const series = `${scope}/${normalizeName(withCopySuffix(name, first, kind)).key}`;
      for (let n = next.get(series) ?? first; n < end; n += 1) {
        const free = normalizeName(withCopySuffix(name, n, kind));
        if (isTaken(free.key)) continue;
        next.set(series, n + 1);
        return free;
      }
      next.set(series, end);
    }
  };
}

/** Le nom, avec l'extension du format s'il ne la porte pas déjà (casse ignorée, nom non vide devant). */
export function withExtension(name: string, extension: string): string {
  const suffix = `.${extension}`;
  const done = name.length > suffix.length && name.slice(-suffix.length).toLowerCase() === suffix;
  return done ? name : `${name}${suffix}`;
}
