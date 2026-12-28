// Reconnaissance du type d'un contenu d'après ses premiers octets (D-94) : liste fermée, jamais l'extension ni le
// type déclaré. Pur et défensif : le contenu est non fiable, aucune lecture hors du tampon, aucune exception,
// parcours borné.

import { looksLikeText } from './text.ts';

export type MediaType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/gif'
  | 'image/webp'
  | 'image/avif'
  | 'application/pdf'
  | 'text/plain';

export interface MediaInfo {
  type: MediaType;
  /** Largeur × hauteur lues dans l'en-tête ; nul si inconnues (jamais d'estimation) ou pour un PDF ou un texte. */
  pixels: number | null;
}

/** Octets d'en-tête que le gestionnaire garde pour `sniffMedia` : le parcours des segments JPEG s'arrête là (F11). */
export const JPEG_SCAN_LIMIT = 1_048_576;
const PDF_WINDOW = 1024;
const MAX_BOXES = 10_000;
const MAX_JPEG_SEGMENTS = 100_000;

const be16 = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const be32 = (b: Uint8Array, at: number): number =>
  (((b[at] ?? 0) << 24) | ((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0)) >>>
  0;
const le16 = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const le24 = (b: Uint8Array, at: number): number =>
  (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8) | ((b[at + 2] ?? 0) << 16);

const startsWith = (b: Uint8Array, at: number, bytes: readonly number[]): boolean =>
  at >= 0 && at + bytes.length <= b.length && bytes.every((v, i) => b[at + i] === v);
const ascii = (text: string): number[] =>
  Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
const text = (b: Uint8Array, at: number, n: number): string =>
  at + n <= b.length ? String.fromCharCode(...b.subarray(at, at + n)) : '';

/** Produit des dimensions ; nul si une dimension manque, plafonné à un entier sûr (la colonne est un bigint). */
function area(width: number, height: number): number | null {
  if (width <= 0 || height <= 0) return null;
  const product = width * height;
  return Number.isSafeInteger(product) ? product : Number.MAX_SAFE_INTEGER;
}

const isSof = (marker: number): boolean =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * Dimensions d'un JPEG : parcours des segments jusqu'au premier SOF, dans `JPEG_SCAN_LIMIT` octets. Les segments
 * EXIF, ICC et MPF des photos de téléphone peuvent repousser le SOF au-delà de 64 Kio (F11). Longueur de segment
 * inférieure à 2, segment hors du tampon, SOS avant tout SOF ou borne atteinte : dimensions inconnues.
 */
function jpegPixels(b: Uint8Array): number | null {
  const end = Math.min(b.length, JPEG_SCAN_LIMIT);
  let at = 2;
  for (let n = 0; n < MAX_JPEG_SEGMENTS && at + 1 < end; n++) {
    if (b[at] !== 0xff) return null; // octets parasites entre segments : pas de resynchronisation
    let marker = b[at + 1] ?? 0xff;
    at += 1;
    // Bourrage : une suite de 0xFF précède légitimement un marqueur.
    while (marker === 0xff && at + 1 < end) {
      at += 1;
      marker = b[at] ?? 0;
    }
    at += 1;
    if (marker === 0xff || marker === 0x00) return null;
    // Sans longueur : SOI, TEM, RSTn.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9 || marker === 0xda) return null; // fin d'image, début des données : plus de SOF
    if (at + 2 > end) return null;
    const length = be16(b, at);
    if (length < 2) return null;
    if (isSof(marker)) {
      // longueur, précision (1), hauteur (2), largeur (2)
      if (length < 8 || at + 7 > end) return null;
      return area(be16(b, at + 5), be16(b, at + 3));
    }
    at += length;
  }
  return null;
}

function pngPixels(b: Uint8Array): number | null {
  if (!startsWith(b, 12, ascii('IHDR')) || b.length < 24) return null;
  return area(be32(b, 16), be32(b, 20));
}

function gifPixels(b: Uint8Array): number | null {
  return b.length < 10 ? null : area(le16(b, 6), le16(b, 8));
}

function webpPixels(b: Uint8Array): number | null {
  const chunk = text(b, 12, 4);
  if (chunk === 'VP8 ') {
    if (!startsWith(b, 23, [0x9d, 0x01, 0x2a]) || b.length < 30) return null;
    return area(le16(b, 26) & 0x3fff, le16(b, 28) & 0x3fff);
  }
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f || b.length < 25) return null;
    const bits =
      ((b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24)) >>> 0;
    return area((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === 'VP8X') {
    if (b.length < 30) return null;
    return area(le24(b, 24) + 1, le24(b, 27) + 1);
  }
  return null;
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs']);

/** AVIF : `ftyp` en tête, une marque `avif` ou `avis`, aucune marque HEIC ; dimensions : le plus grand `ispe`. */
function avif(b: Uint8Array): { pixels: number | null } | null {
  if (b.length < 16 || text(b, 4, 4) !== 'ftyp') return null;
  const ftypSize = be32(b, 0);
  if (ftypSize < 16) return null;
  const brands = [text(b, 8, 4)];
  for (let at = 16; at + 4 <= Math.min(ftypSize, b.length); at += 4) brands.push(text(b, at, 4));
  if (!brands.some((x) => x === 'avif' || x === 'avis')) return null;
  if (brands.some((x) => HEIC_BRANDS.has(x))) return null;

  let best = 0;
  let boxes = 0;
  const walk = (from: number, to: number, depth: number): void => {
    let at = from;
    while (at + 8 <= to && boxes < MAX_BOXES) {
      boxes += 1;
      let size = be32(b, at);
      const type = text(b, at + 4, 4);
      let header = 8;
      if (size === 1) {
        // Taille sur 64 bits : seules les tailles tenant dans 32 bits sont suivies.
        if (be32(b, at + 8) !== 0 || at + 16 > to) return;
        size = be32(b, at + 12);
        header = 16;
      } else if (size === 0) {
        size = to - at;
      }
      if (size < header) return;
      const stop = Math.min(at + size, to);
      const body = at + header;
      if (type === 'ispe' && body + 12 <= stop) {
        const pixels = area(be32(b, body + 4), be32(b, body + 8));
        if (pixels !== null && pixels > best) best = pixels;
      } else if (depth < 4 && (type === 'iprp' || type === 'ipco')) {
        walk(body, stop, depth + 1);
      } else if (depth < 4 && type === 'meta') {
        walk(body + 4, stop, depth + 1); // « full box » : version et drapeaux d'abord
      }
      at += size;
    }
  };
  walk(0, b.length, 0);
  return { pixels: best > 0 ? best : null };
}

/** Comme `sniffMedia`, sauf le texte. `undefined` : un PNG coupé, qui n'est rien, pas même du texte. */
export function sniffBinary(head: Uint8Array): MediaInfo | null | undefined {
  if (startsWith(head, 0, [0xff, 0xd8, 0xff]))
    return { type: 'image/jpeg', pixels: jpegPixels(head) };
  if (startsWith(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { type: 'image/png', pixels: pngPixels(head) };
  }
  if (startsWith(head, 0, ascii('GIF87a')) || startsWith(head, 0, ascii('GIF89a'))) {
    return { type: 'image/gif', pixels: gifPixels(head) };
  }
  if (startsWith(head, 0, ascii('RIFF')) && startsWith(head, 8, ascii('WEBP'))) {
    return { type: 'image/webp', pixels: webpPixels(head) };
  }
  const found = avif(head);
  if (found !== null) return { type: 'image/avif', pixels: found.pixels };
  // `%PDF-` dans les 1 024 premiers octets, comme les lecteurs de PDF.
  const pdf = ascii('%PDF-');
  const last = Math.min(PDF_WINDOW, head.length) - pdf.length;
  for (let at = 0; at <= last; at++) {
    if (startsWith(head, at, pdf)) return { type: 'application/pdf', pixels: null };
  }
  // Signature d'un PNG coupé : elle finit par la marque des vieux fichiers DOS.
  return startsWith(head, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]) ? undefined : null;
}

/**
 * Type reconnu d'après les premiers octets du contenu, ou `null` si rien de la liste fermée (JPEG, PNG, GIF, WebP,
 * AVIF, PDF, texte). Jamais HEIC ni rien d'autre ; un SVG ou une page HTML ne sont que du texte (D-127). `head` : les
 * premiers octets, au plus `JPEG_SCAN_LIMIT` ; `more` : le contenu continue après.
 */
export function sniffMedia(head: Uint8Array, more = false): MediaInfo | null {
  const binary = sniffBinary(head);
  if (binary !== null) return binary ?? null;
  return looksLikeText(head, more) ? { type: 'text/plain', pixels: null } : null;
}
