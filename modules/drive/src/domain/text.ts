// Reconnaissance et lecture d'un texte d'après ses octets (D-127, D-129) : jamais l'extension ni le type déclaré. Pur.
// La page d'aperçu suit les mêmes règles (`apps/web/viewer/src/decode.ts`). Un texte de 2 Mio se lit sur le fil unique
// de `core` : pas d'expression régulière avec fonction ou tableau, qui coûte dix fois plus sur un fichier fait exprès.

/** Caractères de commande qu'un texte n'emploie pas ; restent tabulation, fins de ligne, saut de page et échappement. */
// eslint-disable-next-line no-control-regex
const COMMANDS = /[\0-\x08\x0b\x0e-\x1a\x1c-\x1f\x7f]/;
/** Codes sans caractère dans l'encodage de Windows. */
const UNUSED = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);
/** Le caractère de chaque octet dans l'encodage de Windows. */
const WINDOWS = Uint16Array.from(
  new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 256 }, (_, i) => i)),
  (character) => character.charCodeAt(0),
);

export interface ReadText {
  text: string;
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252';
  /** Des octets ne se lisent pas : `\ufffd` les remplace. */
  damaged: boolean;
}

function strict(bytes: Uint8Array, encoding: string, more: boolean): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: more });
  } catch {
    return null;
  }
}

/** Plus d'accents bien écrits que de fautes. */
function mostlyRight(text: string): boolean {
  let balance = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0xfffd) balance -= 1;
    // Un caractère écrit en deux moitiés ne compte qu'une fois.
    else if (code > 0x7f && (code < 0xdc00 || code > 0xdfff)) balance += 1;
  }
  return balance > 0;
}

function windows(bytes: Uint8Array): string | null {
  const units = new Uint16Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    if (UNUSED.has(byte)) return null;
    units[i] = WINDOWS[byte] ?? 0;
  }
  return new TextDecoder('utf-16le', { ignoreBOM: true }).decode(units);
}

/**
 * Le texte de ces octets, ou null si ce n'en est pas un : UTF-16 marqué, UTF-8, UTF-8 abîmé, ou l'ancien encodage de
 * Windows. `more` : le contenu continue après `start`, dont le dernier caractère peut être coupé.
 */
export function readText(start: Uint8Array, more = false): ReadText | null {
  // Les vieux fichiers DOS finissent par une marque, qui n'est pas du texte.
  const bytes = !more && start.at(-1) === 0x1a ? start.subarray(0, -1) : start;
  const [a, b, c] = bytes;
  const sane = (
    text: string | null,
    encoding: ReadText['encoding'],
    damaged = false,
  ): ReadText | null => (text === null || COMMANDS.test(text) ? null : { text, encoding, damaged });

  if (a === 0xff && b === 0xfe) return sane(strict(bytes, 'utf-16le', more), 'utf-16le');
  if (a === 0xfe && b === 0xff) return sane(strict(bytes, 'utf-16be', more), 'utf-16be');
  const text = strict(bytes, 'utf-8', more);
  if (text !== null) return sane(text, 'utf-8');
  const loose = new TextDecoder('utf-8').decode(bytes, { stream: more });
  const marked = a === 0xef && b === 0xbb && c === 0xbf;
  if (marked || mostlyRight(loose)) return sane(loose, 'utf-8', true);
  return sane(windows(bytes), 'windows-1252');
}

export const looksLikeText = (start: Uint8Array, more = false): boolean =>
  readText(start, more) !== null;
