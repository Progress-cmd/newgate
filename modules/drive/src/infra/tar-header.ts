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
 * Débuts d'autres formats, qu'un nom de fichier peut imiter : ceux que ClamAV reconnaît avant « ustar » (les signatures
 * qui suivent celle du tar dans `filetypes_int.h` l'emportent, mesuré avec la 1.4.7), et ceux qu'un autre logiciel
 * ouvrirait. Ceux qui portent un octet de contrôle n'y sont pas : le premier nom n'en a jamais.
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
  ...['MM', 'II*', 'GIF', '%!PS-Adobe-', 'SQLite format 3', '[aliases]', 'SIP-HIT (SIP/H'],
  ...['{ "Magic": "CLAMJSONv0"', '\x89PNG', '\xff\xd8\xff', '\xe4R\\{\x8c\xd8\xa7M'],
  ...['\x60\xea', '\x71\xc7', '\xc7\x71', '\x78\x9f', '\xca\xfe\xba\xbe', '\xfe\xed\xfa'],
  ...['\xce\xfa\xed\xfe', '\xcf\xfa\xed\xfe', '\xfd7zXZ'],
];
/** Sans « ustar », ClamAV ne pense à un tar que si aucune signature ne convient. */
const OTHER_STARTS_OLD = ['BM', 'ID3', 'OggS', '.RMF', '\xff\xfb\x90', '\xb6\xb9\xac\xae'];
/** Première ligne d'un mail : un champ et ses deux-points, ou le « From » d'une boîte mbox. */
const MAIL_START = /^(>?From |[A-Za-z][\w-]*:)/;
/** Débuts de formats que des logiciels cherchent plus loin que le premier octet. */
const FAR_STARTS = ['%PDF-', 'Rar!', '7z\xbc\xaf', 'MSCF'];

const hasFarStart = (bytes: Buffer): boolean =>
  FAR_STARTS.some((sign) => bytes.includes(sign, 0, 'latin1'));

/** Aucun octet de contrôle, puis des octets nuls jusqu'au bout. */
function isPlain(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- justement.
  return /^[^\x00-\x1f\x7f]*\0*$/.test(value);
}

/** Nombre en octal, entouré au plus d'espaces devant et d'espaces ou d'octets nuls derrière. */
function octal(field: string): number | null {
  const digits = /^ *([0-7]+)[ \0]*$/.exec(field)?.[1];
  return digits === undefined ? null : Number.parseInt(digits, 8);
}

/** Somme de contrôle annoncée, si c'est la bonne : comptée sans le signe des octets, ou avec, comme d'anciens outils. */
function checksum(block: Buffer): 'unsigned' | 'signed' | null {
  const told = octal(block.toString('latin1', SUM.from, SUM.to));
  if (told === null) return null;
  let unsigned = 0;
  let high = 0;
  for (let at = 0; at < TAR_BLOCK; at += 1) {
    const byte = at >= SUM.from && at < SUM.to ? 32 : (block[at] ?? 0);
    unsigned += byte;
    if (byte > 127) high += 256;
  }
  if (told === unsigned) return 'unsigned';
  return told === unsigned - high ? 'signed' : null;
}

/**
 * Ce que ClamAV fait d'un contenu dont voici le début : `marked` et `old`, un tar avec ou sans « ustar » ; `lure`, un
 * contenu qui ressemble à un tar pour lui ou pour d'autres logiciels, mais pas pour tous. Null : rien d'un tar.
 */
export function tarKind(start: Buffer): 'marked' | 'old' | 'lure' | null {
  const marked = start.toString('latin1', 257, 262) === 'ustar';
  const sum = start.length < TAR_BLOCK ? null : checksum(start);
  if (!marked && sum === null) return null;
  const name = start.toString('latin1', 0, 100);
  const starts = marked ? OTHER_STARTS : [...OTHER_STARTS, ...OTHER_STARTS_OLD];
  const isOther = starts.some((sign) => name.startsWith(sign)) || MAIL_START.test(name);
  if (isOther || !isPlain(name)) return 'lure';
  // Sans « ustar », ClamAV ne connaît que la somme sans signe.
  if (!marked && sum === 'signed') return 'lure';
  return marked ? 'marked' : 'old';
}

/**
 * - `end` : bloc vide ;
 * - `file` : ClamAV en lit le contenu ;
 * - `empty` : dossier, lien, périphérique ; ClamAV passe à l'en-tête suivant sans regarder la taille ;
 * - `name` et `attributes` : nom long et en-tête étendu de l'entrée suivante, dont ClamAV saute les données ; `shared`,
 *   de toutes les suivantes.
 */
export interface TarHeader {
  kind: 'end' | 'file' | 'empty' | 'name' | 'attributes' | 'shared';
  size: number;
}

const KINDS: readonly (readonly [string, TarHeader['kind']])[] = [
  ['0\x007', 'file'],
  ['123456', 'empty'],
  ['LK', 'name'],
  ['x', 'attributes'],
  ['g', 'shared'],
];

/** Un bloc d'en-tête, ou null s'il n'est pas exactement celui d'un tar. `marked` : ce tar porte « ustar » partout. */
export function readTarHeader(block: Buffer, marked: boolean): TarHeader | null {
  if (block.every((byte) => byte === 0)) return { kind: 'end', size: 0 };
  const field = (from: number, to: number): string => block.toString('latin1', from, to);
  if (block[0] === 0 || (marked && !/^ustar[ \0]/.test(field(257, 263)))) return null;
  // Un nom peut porter un octet de contrôle (« Icon\r » de macOS), pas reprendre après un octet nul.
  if (!TEXTS.every(([from, to]) => /^[^\0]*\0*$/.test(field(from, to)))) return null;
  const isNumber = ([from, to]: readonly [number, number]): boolean => {
    // Vide, ou en binaire quand l'octal ne suffit pas : ces champs-là, ClamAV ne les lit pas.
    const value = field(from, to);
    return /^(\0*$|[\x80\xff])/.test(value) || octal(value) !== null;
  };
  if (!NUMBERS.every(isNumber) || checksum(block) === null || hasFarStart(block)) return null;

  const kind = KINDS.find(([types]) => types.includes(field(156, 157)))?.[1];
  const size = octal(field(124, 136));
  if (kind === undefined || size === null) return null;
  // Une taille sans données, ou l'inverse : ClamAV et les autres logiciels ne chercheraient pas la suite au même endroit.
  // De même un fichier au nom de dossier, dont Python ne saute pas les données.
  const isFolder = kind === 'empty' || (kind === 'file' && /\/\0*$/.test(field(0, 100)));
  if (isFolder ? size !== 0 : size === 0 && kind !== 'file') return null;
  return { kind, size };
}

/** Attributs qui changent la façon de lire les données, et que ClamAV ignore : fichiers à trous. */
const RESHAPING = /^(GNU\.sparse\.|SCHILY\.realsize$|SUN\.holesdata$)/;

/**
 * Les données d'un nom long ou d'attributs, que ClamAV saute : rien d'autre que ce qu'elles doivent être, ou null.
 * 7-Zip, devant un nom long qui n'en est pas un, y cherche des entrées (mesuré avec la version 26). `size` : la taille
 * de l'entrée suivante, si un attribut la redit.
 */
export function readTarExtra(kind: TarHeader['kind'], data: Buffer): { size?: number } | null {
  if (hasFarStart(data)) return null;
  if (kind === 'name') return isPlain(data.toString('latin1')) ? {} : null;
  const extra: { size?: number } = {};
  // Suite de « longueur clé=valeur », la longueur comptant toute la ligne.
  for (let at = 0; at < data.length;) {
    const line = data.toString('latin1', at, at + 512);
    // Un blanc avant la clé : GNU tar l'ignore.
    // eslint-disable-next-line no-control-regex -- justement.
    const [, digits, key] = /^([1-9]\d{0,6}) ([^=\s\x00-\x1f]+)=/.exec(line) ?? [];
    if (digits === undefined || key === undefined || RESHAPING.test(key)) return null;
    const from = at + `${digits} ${key}=`.length;
    const end = at + Number(digits);
    // Hors des données, il n'y a pas non plus de retour à la ligne.
    if (end <= from || data[end - 1] !== 10) return null;
    if (key === 'size') {
      const value = data.toString('latin1', from, end - 1);
      if (kind === 'shared' || extra.size !== undefined || !/^\d{1,12}$/.test(value)) return null;
      extra.size = Number(value);
    }
    at = end;
  }
  return extra;
}
