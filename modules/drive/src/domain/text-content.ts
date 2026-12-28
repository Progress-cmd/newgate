// Texte d'un fichier, tel qu'on le modifie, et retour en octets (D-129). Toujours écrit en UTF-8 ; les fins de ligne
// et la marque de début sont gardées. Mêmes règles que l'aperçu (`apps/web/viewer/src/decode.ts`). Pur.
import { sniffMedia } from './media.ts';

/** Texte modifiable le plus gros, comme l'aperçu (2 Mio). */
export const MAX_TEXT_BYTES = 2_097_152;

export const LINE_ENDINGS = ['lf', 'crlf', 'cr'] as const;
export type LineEnding = (typeof LINE_ENDINGS)[number];

/** Ce que la page rend tel quel à l'enregistrement. */
export interface TextFormat {
  /** Marque d'UTF-8 au début : Excel en a besoin pour lire les accents d'un `.csv`. */
  bom: boolean;
  lineEnding: LineEnding;
}

export interface TextContent {
  /** Lignes séparées par `\n` seulement. */
  text: string;
  format: TextFormat;
  /** Encodage d'origine, que l'enregistrement remplacera par UTF-8. */
  convertedFrom: 'utf-16le' | 'utf-16be' | 'windows-1252' | null;
  /** L'enregistrement donnera à toutes les lignes la même fin. */
  mixedLineEndings: boolean;
  /** Des octets ne se lisent pas : les réécrire les perdrait. */
  damaged: boolean;
}

const EOL: Record<LineEnding, string> = { lf: '\n', crlf: '\r\n', cr: '\r' };
const TABLES = new Set(['csv', 'tsv']);
const DOS_END = '\u001a';

const isText = (bytes: Uint8Array): boolean => sniffMedia(bytes)?.type === 'text/plain';

function decoded(
  bytes: Uint8Array,
): Pick<TextContent, 'text' | 'convertedFrom' | 'damaged'> & { bom: boolean } {
  const [a, b, c] = bytes;
  for (const [encoding, marked] of [
    ['utf-16le', a === 0xff && b === 0xfe],
    ['utf-16be', a === 0xfe && b === 0xff],
  ] as const) {
    if (!marked) continue;
    const text = new TextDecoder(encoding).decode(bytes);
    return { text, convertedFrom: encoding, damaged: false, bom: true };
  }
  const bom = a === 0xef && b === 0xbb && c === 0xbf;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { text, convertedFrom: null, damaged: false, bom };
  } catch {
    const loose = new TextDecoder('utf-8').decode(bytes);
    const wrong = loose.match(/\ufffd/g)?.length ?? 0;
    // Plus d'accents bien écrits que de fautes : de l'UTF-8 abîmé, pas un autre encodage.
    if ((loose.match(/[^\0-\x7f\ufffd]/gu)?.length ?? 0) > wrong) {
      return { text: loose, convertedFrom: null, damaged: true, bom };
    }
    const text = new TextDecoder('windows-1252').decode(bytes);
    return { text, convertedFrom: 'windows-1252', damaged: false, bom: false };
  }
}

/** Le texte de ces octets, ou null si ce n'en est pas un. `extension` : en minuscules, sans point. */
export function decodeContent(bytes: Uint8Array, extension: string): TextContent | null {
  if (!isText(bytes)) return null;
  const { text: raw, bom, convertedFrom, damaged } = decoded(bytes);
  const whole = raw.endsWith(DOS_END) ? raw.slice(0, -1) : raw;
  const counts: Record<LineEnding, number> = { lf: 0, crlf: 0, cr: 0 };
  const text = whole.replace(/\r\n|\r|\n/g, (end) => {
    counts[end === '\n' ? 'lf' : end === '\r' ? 'cr' : 'crlf'] += 1;
    return '\n';
  });
  const used = LINE_ENDINGS.filter((end) => counts[end] > 0);
  return {
    text,
    format: {
      bom: bom || (convertedFrom === 'windows-1252' && TABLES.has(extension)),
      lineEnding: used.reduce<LineEnding>((a, b) => (counts[b] > counts[a] ? b : a), 'lf'),
    },
    convertedFrom,
    mixedLineEndings: used.length > 1,
    damaged,
  };
}

/** Les octets à enregistrer, ou null si le fichier ne serait plus reconnu comme un texte. */
export function encodeContent(text: string, format: TextFormat): Uint8Array | null {
  const lines = text.replace(/\r\n|\r|\n/g, EOL[format.lineEnding]);
  const bytes = Buffer.from(`${format.bom ? '\ufeff' : ''}${lines}`);
  return isText(bytes) ? bytes : null;
}
