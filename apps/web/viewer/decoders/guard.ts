// Contrôle de taille aux décodeurs JPEG 2000 et JBIG2 de pdf.js (AV87). `maxImageSize` ne compare que les
// dimensions écrites dans le dictionnaire du PDF, et jamais celles d'un masque : un flux peut en annoncer
// d'autres. Ici, on lit celles du flux avant de lancer le décodage.
//
// Ce module est transpilé tel quel à la construction (vite.viewer.config.ts) : il n'importe rien.

/** Le plafond de `maxImageSize` (viewer/src/pdf.ts). */
export const MAX_IMAGE_PIXELS = 40_000_000;
/** Somme des régions d'une image JBIG2 : une page entière et ses blocs par-dessus, pas davantage. */
const MAX_REGION_PIXELS = 2 * MAX_IMAGE_PIXELS;
/** La norme permet 16 384 composantes ; une image de PDF n'en a que quelques-unes. */
const MAX_COMPONENTS = 8;
/** La norme n'en permet pas davantage (indice de tuile sur 16 bits). */
const MAX_TILES = 65_535;
/** Les mots de pdf.js, que la page reconnaît pour dire qu'une image n'est pas affichée. */
const IMAGE_REMOVED = 'Warning: Image exceeded maximum allowed size and was removed.';
/** Flux que le contrôle ne sait pas lire : non décodé, et la page le dit aussi. */
const IMAGE_UNCHECKED = 'Warning: Image could not be checked and was not decoded.';

export type Refusal = 'too-large' | 'unreadable' | null;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const startsWith = (bytes: Uint8Array, at: number, ...expected: number[]) =>
  expected.every((byte, i) => bytes[at + i] === byte);

/** Position du flux de code : au début, ou dans la première boîte `jp2c` d'un fichier JP2. */
function codestreamStart(bytes: Uint8Array): number | null {
  if (startsWith(bytes, 0, 0xff, 0x4f)) return 0;
  if (!startsWith(bytes, 0, 0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a)) {
    return null;
  }
  const data = view(bytes);
  let at = 0;
  while (at + 8 <= bytes.length) {
    let length = data.getUint32(at);
    let header = 8;
    if (length === 1) {
      if (at + 16 > bytes.length || data.getUint32(at + 8) !== 0) return null;
      length = data.getUint32(at + 12);
      header = 16;
    }
    // `jp2c`
    if (data.getUint32(at + 4) === 0x6a703263) return at + header;
    if (length < header) return null;
    at += length;
  }
  return null;
}

/** Dimensions lues dans le marqueur SIZ, qui suit obligatoirement SOC (ISO 15444-1, A.5.1). */
export function jpxRefusal(bytes: Uint8Array): Refusal {
  const start = codestreamStart(bytes);
  if (start === null || !startsWith(bytes, start, 0xff, 0x4f, 0xff, 0x51)) return 'unreadable';
  if (start + 42 > bytes.length) return 'unreadable';
  const data = view(bytes);
  const [
    width = 0,
    height = 0,
    left = 0,
    top = 0,
    tileWidth = 0,
    tileHeight = 0,
    tileLeft = 0,
    tileTop = 0,
  ] = Array.from({ length: 8 }, (_, i) => data.getUint32(start + 8 + 4 * i));
  const components = data.getUint16(start + 40);
  if (width <= left || height <= top) return 'unreadable';
  if ((width - left) * (height - top) > MAX_IMAGE_PIXELS) return 'too-large';
  if (tileWidth === 0 || tileHeight === 0 || tileLeft > left || tileTop > top) return 'unreadable';
  const tiles =
    Math.ceil((width - tileLeft) / tileWidth) * Math.ceil((height - tileTop) / tileHeight);
  if (tiles > MAX_TILES || components === 0 || components > MAX_COMPONENTS) return 'unreadable';
  return null;
}

/** Régions qui portent leur taille dans leurs huit premiers octets (T.88, 7.4). */
const REGIONS = new Set([4, 6, 7, 20, 22, 23, 36, 38, 39, 40, 42, 43]);
const PAGE_INFORMATION = 48;
/** En-tête le plus court : numéro, type, nombre de renvois, page, longueur. */
const SHORTEST_HEADER = 11;

/**
 * Parcourt les segments (T.88, 7.2), sans en-tête de fichier : c'est la forme qu'un PDF embarque. Les tailles
 * des symboles, codées dans les données de leurs dictionnaires, ne sont pas vérifiables ici. Celle des motifs
 * est dans un en-tête fixe (HDPW, HDPH, GRAYMAX), et le décodeur la borne déjà.
 */
export function jbig2Refusal(...streams: Uint8Array[]): Refusal {
  let regions = 0;
  for (const bytes of streams) {
    const data = view(bytes);
    let at = 0;
    while (bytes.length - at >= SHORTEST_HEADER) {
      const number = data.getUint32(at);
      const flags = data.getUint8(at + 4);
      const type = flags & 0x3f;
      let count = data.getUint8(at + 5) >> 5;
      let next = at + 6;
      if (count === 7) {
        if (at + 9 > bytes.length) return 'unreadable';
        count = data.getUint32(at + 5) & 0x1fffffff;
        next = at + 9 + Math.ceil((count + 1) / 8);
      }
      next += count * (number <= 256 ? 1 : number <= 65_536 ? 2 : 4);
      next += flags & 0x40 ? 4 : 1;
      if (next + 4 > bytes.length) return 'unreadable';
      const length = data.getUint32(next);
      const body = next + 4;
      // Longueur inconnue : il faudrait décoder pour trouver le segment suivant.
      if (length === 0xffffffff) return 'unreadable';
      if (type === PAGE_INFORMATION || REGIONS.has(type)) {
        if (length < 8 || body + 8 > bytes.length) return 'unreadable';
        const width = data.getUint32(body);
        const height = data.getUint32(body + 4);
        // Une page en bandes annonce une hauteur inconnue : seule sa largeur se juge.
        const unknown = type === PAGE_INFORMATION && height === 0xffffffff;
        const pixels = width * (unknown ? 1 : height);
        if (pixels > MAX_IMAGE_PIXELS) return 'too-large';
        if (type !== PAGE_INFORMATION) regions += pixels;
        if (regions > MAX_REGION_PIXELS) return 'too-large';
      }
      at = body + length;
    }
  }
  return null;
}

/** Les exports d'un décodeur : sa mémoire et des fonctions aux noms courts. */
type Exports = Record<string, unknown>;
type Instantiate<T extends Exports> = (imports: object) => T;
type Decode = (...args: number[]) => number;

/**
 * Remplace le décodeur `name` du module par un appel contrôlé. `read` désigne, dans la mémoire du module, les
 * flux que reçoit cet appel.
 */
function guard<T extends Exports>(
  instantiate: Instantiate<T>,
  name: string,
  read: (memory: ArrayBuffer, args: number[]) => Uint8Array[],
  refusal: (streams: Uint8Array[]) => Refusal,
) {
  return (imports: object): T => {
    const exports = instantiate(imports);
    const decode = exports[name];
    if (typeof decode !== 'function') throw new Error(`decoder export ${name} is missing`);
    const memory = Object.values(exports).find(
      (value): value is { buffer: ArrayBuffer } =>
        typeof value === 'object' && value !== null && 'buffer' in value,
    );
    if (!memory) throw new Error('decoder memory is missing');
    const guarded: Decode = (...args) => {
      // La mémoire grandit en changeant de tampon : il se relit à chaque appel.
      const reason = refusal(read(memory.buffer, args));
      if (reason === null) return (decode as Decode)(...args);
      console.warn(reason === 'too-large' ? IMAGE_REMOVED : IMAGE_UNCHECKED);
      // Sans image produite, pdf.js traite ce code comme un échec du décodage et passe à la suite.
      return 1;
    };
    return { ...exports, [name]: guarded };
  };
}

const slice = (memory: ArrayBuffer, at = 0, length = 0) =>
  new Uint8Array(memory, at >>> 0, length >>> 0);

/** `_jp2_decode(ptr, size, …)` */
export const guardJpx = <T extends Exports>(instantiate: Instantiate<T>, name: string) =>
  guard(
    instantiate,
    name,
    (memory, [at, size]) => [slice(memory, at, size)],
    ([stream = new Uint8Array()]) => jpxRefusal(stream),
  );

/** `_jbig2_decode(ptr, size, width, height, globalsPtr, globalsSize)` */
export const guardJbig2 = <T extends Exports>(instantiate: Instantiate<T>, name: string) =>
  guard(
    instantiate,
    name,
    (memory, [at, size, , , globals, globalsSize]) => [
      slice(memory, at, size),
      slice(memory, globals, globalsSize),
    ],
    (streams) => jbig2Refusal(...streams),
  );
