// Reconnaissance d'un texte d'après ses premiers octets (D-127) : jamais l'extension ni le type déclaré. Pur.

/** Caractères de commande qu'un texte n'emploie pas ; restent tabulation, fins de ligne, saut de page et échappement. */
// eslint-disable-next-line no-control-regex
const COMMANDS = /[\0-\x08\x0b\x0e-\x1a\x1c-\x1f\x7f]/;
/** Codes sans caractère dans l'encodage de Windows. */
const UNUSED = new Set([0x81, 0x8d, 0x8f, 0x90, 0x9d]);

/** UTF-8 abîmé : plus d'accents bien écrits que de fautes. La page d'aperçu suit la même règle (`decode.ts`). */
function readsAlmost(bytes: Uint8Array, more: boolean): boolean {
  const text = new TextDecoder('utf-8').decode(bytes, { stream: more });
  const wrong = text.match(/\ufffd/g)?.length ?? 0;
  return (text.match(/[^\0-\x7f\ufffd]/gu)?.length ?? 0) > wrong && !COMMANDS.test(text);
}

function reads(bytes: Uint8Array, encoding: string, more: boolean): boolean {
  try {
    return !COMMANDS.test(
      new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: more }),
    );
  } catch {
    return false;
  }
}

/**
 * Vrai pour un texte en UTF-8, en UTF-16 marqué ou dans l'ancien encodage de Windows. `more` : le contenu continue
 * après `start`, dont le dernier caractère peut être coupé.
 */
export function looksLikeText(start: Uint8Array, more = false): boolean {
  // Les vieux fichiers DOS finissent par une marque.
  const head = !more && start.at(-1) === 0x1a ? start.subarray(0, -1) : start;
  if (head[0] === 0xff && head[1] === 0xfe) return reads(head, 'utf-16le', more);
  if (head[0] === 0xfe && head[1] === 0xff) return reads(head, 'utf-16be', more);
  if (reads(head, 'utf-8', more) || readsAlmost(head, more)) return true;
  return !head.some((byte) => UNUSED.has(byte)) && reads(head, 'windows-1252', false);
}
