// En-têtes d'un tar, lus comme ClamAV les lit (D-132, `libclamav/untar.c` de la 1.4.7), et refusés dès qu'un autre
// logiciel pourrait les lire autrement.

export const TAR_BLOCK = 512;
const SUM = { from: 148, to: 156 };
/** Droits, propriétaire, groupe et date. La taille est à part. */
const NUMBERS = [
  [100, 108],
  [108, 116],
  [116, 124],
  [136, 148],
] as const;
/** Nom, et cible d'un lien. */
const TEXTS = [
  [0, 100],
  [157, 257],
] as const;

/**
 * Débuts d'autres formats que ClamAV sait ouvrir, et qu'un nom de fichier peut imiter. Ceux qui portent un octet de
 * contrôle n'y sont pas : aucun nom n'en a.
 */
const OTHER_STARTS = [
  ...[
    'MZ',
    'BZh',
    'Rar!',
    '%PDF-',
    '{\\rt',
    'MSCF',
    'SZDD',
    'ITSF',
    'EGGA',
    'xar!',
    'RIFF',
    'RIFX',
  ],
  ...['FWS', 'CWS', 'ZWS', '0707', '#@~^', 'begin ', '(This file must be', 'HWP Document'],
  ...['\x60\xea', '\x71\xc7', '\xc7\x71', '\x78\x9f', '\xca\xfe\xba\xbe', '\xfe\xed\xfa'],
  ...['\xce\xfa\xed\xfe', '\xcf\xfa\xed\xfe', '\xfd7zXZ'],
];
/** Première ligne d'un mail : un champ et ses deux-points, ou le « From » d'une boîte mbox. */
const MAIL_START = /^(>?From |[A-Za-z][\w-]*:)/;

export function startsLikeAnother(head: Uint8Array): boolean {
  const start = Buffer.from(head.subarray(0, 100)).toString('latin1');
  return OTHER_STARTS.some((sign) => start.startsWith(sign)) || MAIL_START.test(start);
}

/**
 * - `end` : bloc vide ;
 * - `file` : ClamAV en lit le contenu ;
 * - `empty` : dossier, lien, périphérique ; ClamAV passe à l'en-tête suivant sans regarder la taille ;
 * - `name` et `attributes` : nom long et en-tête étendu de l'entrée suivante, dont ClamAV saute les données.
 */
export interface TarHeader {
  kind: 'end' | 'file' | 'empty' | 'name' | 'attributes';
  size: number;
}

const KINDS: readonly (readonly [string, TarHeader['kind']])[] = [
  ['0\x007', 'file'],
  ['123456', 'empty'],
  ['LK', 'name'],
  ['xg', 'attributes'],
];

/** Aucun octet de contrôle, puis des octets nuls jusqu'au bout. */
function isText(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- justement.
  return /^[^\x00-\x1f\x7f]*\0*$/.test(value);
}

/** Nombre en octal, entouré au plus d'espaces devant et d'espaces ou d'octets nuls derrière. */
function octal(field: string): number | null {
  const digits = /^ *([0-7]+)[ \0]*$/.exec(field)?.[1];
  return digits === undefined ? null : Number.parseInt(digits, 8);
}

/** Un bloc d'en-tête, ou null s'il n'est pas exactement celui d'un tar. */
export function readTarHeader(block: Buffer): TarHeader | null {
  if (block.every((byte) => byte === 0)) return { kind: 'end', size: 0 };
  const field = (from: number, to: number): string => block.toString('latin1', from, to);
  if (block[0] === 0 || !/^ustar[ \0]/.test(field(257, 263))) return null;
  if (!TEXTS.every(([from, to]) => isText(field(from, to)))) return null;
  const isNumber = ([from, to]: readonly [number, number]): boolean => {
    // Vide, ou en binaire quand l'octal ne suffit pas : ces champs-là, ClamAV ne les lit pas.
    const value = field(from, to);
    return /^(\0*$|[\x80\xff])/.test(value) || octal(value) !== null;
  };
  if (!NUMBERS.every(isNumber)) return null;

  let unsigned = 0;
  let old = 0;
  for (const [at, value] of block.entries()) {
    const byte = at >= SUM.from && at < SUM.to ? 32 : value;
    unsigned += byte;
    old += byte > 127 ? byte - 256 : byte;
  }
  const sum = octal(field(SUM.from, SUM.to));
  if (sum === null || (sum !== unsigned && sum !== old)) return null;

  const kind = KINDS.find(([types]) => types.includes(field(156, 157)))?.[1];
  const size = octal(field(124, 136));
  if (kind === undefined || size === null) return null;
  // Une taille sans données, ou l'inverse : ClamAV et les autres logiciels ne chercheraient pas la suite au même endroit.
  if (
    (kind === 'empty' && size !== 0) ||
    (size === 0 && (kind === 'name' || kind === 'attributes'))
  )
    return null;
  return { kind, size };
}

/** Débuts de formats que des logiciels cherchent plus loin que le premier octet. */
const FAR_STARTS = ['%PDF-', 'Rar!', '7z\xbc\xaf', 'MSCF'];

/**
 * Les données d'un nom long ou d'attributs, que ClamAV saute : rien d'autre que ce qu'elles doivent être. 7-Zip, devant
 * un nom long qui n'en est pas un, y cherche des entrées (mesuré avec la version 26).
 */
export function isTarExtra(kind: TarHeader['kind'], data: Buffer): boolean {
  if (FAR_STARTS.some((sign) => data.includes(sign, 0, 'latin1'))) return false;
  if (kind === 'name') return isText(data.toString('latin1'));
  // Suite de « longueur clé=valeur », la longueur comptant toute la ligne.
  for (let at = 0; at < data.length;) {
    const [, digits, key] =
      /^([1-9]\d{0,6}) ([^=\n]+)=/.exec(data.toString('latin1', at, at + 512)) ?? [];
    const end = at + Number(digits);
    // Une taille redéfinie : les autres logiciels la suivent, pas ClamAV.
    if (digits === undefined || key === undefined || key === 'size' || end > data.length)
      return false;
    if (end <= at + `${digits} ${key}=`.length || data[end - 1] !== 10) return false;
    at = end;
  }
  return true;
}
