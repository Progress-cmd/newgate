// Texte d'un fichier, tel qu'on le modifie, et retour en octets (D-129). Toujours écrit en UTF-8 ; les fins de ligne
// et la marque de début sont gardées. Pur.
import { sniffBinary } from './media.ts';
import { readText } from './text.ts';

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

function countEnds(text: string): Record<LineEnding, number> {
  const counts = { lf: 0, crlf: 0, cr: 0 };
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x0a) counts.lf += 1;
    else if (code === 0x0d) {
      if (text.charCodeAt(i + 1) === 0x0a) {
        counts.crlf += 1;
        i += 1;
      } else counts.cr += 1;
    }
  }
  return counts;
}

const unified = (text: string): string =>
  text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;

/** Le texte de ces octets, ou null si ce n'en est pas un. `extension` : en minuscules, sans point. */
export function decodeContent(bytes: Uint8Array, extension: string): TextContent | null {
  if (sniffBinary(bytes) !== null) return null;
  const read = readText(bytes);
  if (read === null) return null;
  const { encoding, damaged } = read;
  const counts = countEnds(read.text);
  const used = LINE_ENDINGS.filter((end) => counts[end] > 0);
  // Un texte venu d'UTF-16 portait sa marque : il la garde, en UTF-8.
  const bom =
    encoding === 'utf-8'
      ? bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
      : encoding !== 'windows-1252' || TABLES.has(extension);
  return {
    text: unified(read.text),
    format: {
      bom,
      lineEnding: used.reduce<LineEnding>((a, b) => (counts[b] > counts[a] ? b : a), 'lf'),
    },
    convertedFrom: encoding === 'utf-8' ? null : encoding,
    mixedLineEndings: used.length > 1,
    damaged,
  };
}

/** Octets que prendrait ce texte. */
export function encodedSize(text: string, format: TextFormat): number {
  const lines = unified(text);
  const extra = format.lineEnding === 'crlf' ? countEnds(lines).lf : 0;
  return Buffer.byteLength(lines) + extra + (format.bom ? 3 : 0);
}

/**
 * Les octets à enregistrer, ou null si le fichier ne serait plus reconnu comme un texte, ou pas le même : la moitié d'un
 * emoji ne s'écrit pas.
 */
export function encodeContent(text: string, format: TextFormat): Uint8Array | null {
  if (/\p{Surrogate}/u.test(text)) return null;
  const lines = unified(text);
  const ended = format.lineEnding === 'lf' ? lines : lines.replaceAll('\n', EOL[format.lineEnding]);
  const bytes = Buffer.from(`${format.bom ? '\ufeff' : ''}${ended}`);
  return sniffBinary(bytes) === null && readText(bytes) !== null ? bytes : null;
}
