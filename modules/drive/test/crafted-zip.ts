// Archives ZIP faites à la main, y compris de travers, pour éprouver l'antivirus et la seconde lecture (D-122).
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

export interface CraftedEntry {
  name?: string;
  content: Uint8Array;
  method?: number;
  /** Octets écrits à la place du contenu compressé. */
  data?: Uint8Array;
  flags?: number;
  /** Champs de l'en-tête local ou de la table, s'ils mentent. */
  local?: { method?: number; flags?: number; size?: number; packed?: number; extra?: Uint8Array };
  central?: {
    method?: number;
    flags?: number;
    size?: number;
    packed?: number;
    crc?: number;
    extra?: Uint8Array;
    at?: number;
  };
  /** Descripteur placé après les données : 32 bits, ou 64 bits. */
  descriptor?: 32 | 64;
}

export interface CraftedZip {
  prefix?: Uint8Array;
  /** Octets cachés entre la dernière entrée et la table. */
  gap?: Uint8Array;
  comment?: Uint8Array;
  trailing?: Uint8Array;
  /** Bloc placé avant la fin de la table. */
  beforeEnd?: Uint8Array;
  /** Taille annoncée de la table. */
  tableBytes?: number;
  /** Place annoncée de la table. */
  tableAt?: number;
  /** Nombre d'entrées annoncé. */
  count?: number;
  without?: 'end' | 'table';
}

const DESCRIPTOR_FLAG = 8;

export function craftZip(entries: readonly CraftedEntry[], how: CraftedZip = {}): Buffer {
  const parts: Uint8Array[] = [how.prefix ?? Buffer.alloc(0)];
  const table: Uint8Array[] = [];
  let at = parts[0]?.length ?? 0;
  for (const e of entries) {
    const name = Buffer.from(e.name ?? 'a.bin');
    const method = e.method ?? 8;
    const data = e.data ?? (method === 0 ? e.content : deflateRawSync(e.content));
    const crc = crc32(e.content);
    const flags = (e.flags ?? 0) | (e.descriptor === undefined ? 0 : DESCRIPTOR_FLAG);
    const late = e.descriptor !== undefined;
    const extra = e.local?.extra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.local?.flags ?? flags, 6);
    local.writeUInt16LE(e.local?.method ?? method, 8);
    local.writeUInt32LE(late ? 0 : crc, 14);
    local.writeUInt32LE(e.local?.packed ?? (late ? 0 : data.length), 18);
    local.writeUInt32LE(e.local?.size ?? (late ? 0 : e.content.length), 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    let tail = Buffer.alloc(0);
    if (e.descriptor === 32) {
      tail = Buffer.alloc(16);
      tail.writeUInt32LE(data.length, 8);
      tail.writeUInt32LE(e.content.length, 12);
    } else if (e.descriptor === 64) {
      tail = Buffer.alloc(24);
      tail.writeBigUInt64LE(BigInt(data.length), 8);
      tail.writeBigUInt64LE(BigInt(e.content.length), 16);
    }
    if (late) {
      tail.writeUInt32LE(0x08074b50, 0);
      tail.writeUInt32LE(crc, 4);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.central?.flags ?? flags, 8);
    central.writeUInt16LE(e.central?.method ?? method, 10);
    central.writeUInt32LE(e.central?.crc ?? crc, 16);
    central.writeUInt32LE(e.central?.packed ?? data.length, 20);
    central.writeUInt32LE(e.central?.size ?? e.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    const more = e.central?.extra ?? Buffer.alloc(0);
    central.writeUInt16LE(more.length, 30);
    central.writeUInt32LE(e.central?.at ?? at, 42);
    table.push(central, name, more);
    const all = [local, name, extra, data, tail];
    parts.push(...all);
    at += all.reduce((n, p) => n + p.length, 0);
  }
  if (how.gap !== undefined) {
    parts.push(how.gap);
    at += how.gap.length;
  }
  if (how.without === 'table') return Buffer.concat(parts);
  parts.push(...table);
  if (how.without === 'end') return Buffer.concat(parts);
  const comment = how.comment ?? Buffer.alloc(0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(how.count ?? entries.length, 8);
  end.writeUInt16LE(how.count ?? entries.length, 10);
  end.writeUInt32LE(how.tableBytes ?? table.reduce((n, p) => n + p.length, 0), 12);
  end.writeUInt32LE(how.tableAt ?? at, 16);
  end.writeUInt16LE(comment.length, 20);
  parts.push(how.beforeEnd ?? Buffer.alloc(0));
  return Buffer.concat([...parts, end, comment, how.trailing ?? Buffer.alloc(0)]);
}

/** Extension zip64 d'un en-tête local : les deux tailles, sur 64 bits. */
export function zip64Extra(size: number, packed: number): Buffer {
  const extra = Buffer.alloc(20);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(16, 2);
  extra.writeBigUInt64LE(BigInt(size), 4);
  extra.writeBigUInt64LE(BigInt(packed), 12);
  return extra;
}

/** Extension zip64 d'une ligne de table : les seules valeurs renvoyées, dans l'ordre. */
export function zip64Values(...values: number[]): Buffer {
  const extra = Buffer.alloc(4 + 8 * values.length);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(8 * values.length, 2);
  values.forEach((value, i) => extra.writeBigUInt64LE(BigInt(value), 4 + 8 * i));
  return extra;
}

/** Bloc zip64 de fin de table et son repère. */
export function zip64End(count: number, tableBytes: number, tableAt: number): Buffer {
  const block = Buffer.alloc(76);
  block.writeUInt32LE(0x06064b50, 0);
  block.writeBigUInt64LE(44n, 4);
  block.writeUInt16LE(45, 12);
  block.writeUInt16LE(45, 14);
  block.writeBigUInt64LE(BigInt(count), 24);
  block.writeBigUInt64LE(BigInt(count), 32);
  block.writeBigUInt64LE(BigInt(tableBytes), 40);
  block.writeBigUInt64LE(BigInt(tableAt), 48);
  block.writeUInt32LE(0x07064b50, 56);
  block.writeBigUInt64LE(BigInt(tableAt + tableBytes), 64);
  block.writeUInt32LE(1, 72);
  return block;
}

/** Premier bloc d'un tar, réduit à ce qui le fait reconnaître. */
export function tarHead(): Buffer {
  const head = Buffer.alloc(512);
  head.write('ustar', 257);
  return head;
}

/**
 * Ce que ClamAV déclare sain sans l'avoir lu (mesuré avec clamd 1.4.7). `witness` est le contenu caché, `limit` la
 * taille à partir de laquelle un membre est trop gros.
 */
export function blindSpots(witness: Uint8Array, limit: number): Record<string, Buffer> {
  const big = Buffer.concat([Buffer.alloc(2 * limit), witness]);
  // Comme `commande | zip archive.zip -`, ou Python avec `force_zip64`.
  const wide = craftZip([
    {
      content: witness,
      local: {
        packed: 0xffffffff,
        size: 0xffffffff,
        extra: zip64Extra(witness.length, deflateRawSync(witness).length),
      },
    },
  ]);
  const packed = deflateRawSync(witness).length;
  const late = { content: witness, descriptor: 32 as const };
  // En-tête local, nom, données, descripteur ; puis une ligne de table.
  const lateTableAt = 30 + 5 + packed + 16;
  const lineBytes = 46 + 5;
  const harmless = { content: Buffer.from('rien') };
  const oversized = craftZip([{ content: big }]);
  return {
    'membre trop gros': oversized,
    'membre trop gros, tailles mensongères': craftZip([
      { content: big, local: { size: 100 }, central: { size: 100 } },
    ]),
    zip64: wide,
    'méthode LZMA': craftZip([{ content: witness, method: 14 }]),
    'méthode inconnue': craftZip([{ content: witness, method: 93 }]),
    'méthode locale mensongère': craftZip([{ content: witness, local: { method: 14 } }]),
    'indicateur inhabituel': craftZip([{ content: witness, local: { flags: 0x2000 } }]),
    'table annoncée en zip64, sans extension': craftZip([{ content: witness }], {
      tableAt: 0xffffffff,
    }),
    'taille compressée locale nulle': craftZip([{ content: witness, local: { packed: 0 } }]),
    'deux flux compressés à la suite': craftZip([
      {
        content: witness,
        data: Buffer.concat([deflateRawSync(Buffer.from('rien')), deflateRawSync(witness)]),
      },
    ]),
    'tailles de la table en zip64': craftZip([
      {
        ...late,
        central: {
          size: 0xffffffff,
          packed: 0xffffffff,
          extra: zip64Values(witness.length, packed),
        },
      },
    ]),
    'position dans la table en zip64': craftZip([
      { ...late, central: { at: 0xffffffff, extra: zip64Values(0) } },
    ]),
    'position de la table en zip64': craftZip([late], {
      tableAt: 0xffffffff,
      beforeEnd: zip64End(1, lineBytes, lateTableAt),
    }),
    'prise pour un tar': craftZip([{ name: `${'n'.repeat(227)}ustar`, content: witness }]),
    'prise pour un disque': craftZip([{ name: `${'n'.repeat(482)}EFI PART`, content: witness }]),
    'archive dans le commentaire': craftZip([harmless], { comment: wide }),
    'fin zip64 mensongère': craftZip([harmless], { beforeEnd: zip64End(7, 7, 7) }),
    'taille de table fausse': craftZip([harmless], { tableBytes: 7 }),
    'octet après une archive accrochée': Buffer.concat([
      Buffer.from('bonjour bonjour\n'),
      wide,
      Buffer.from('x'),
    ]),
    'faux programme': Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100), wide]),
    'sans fin de table': craftZip([{ content: witness }], { without: 'end' }),
    'sans table': craftZip([{ content: witness }], { without: 'table' }),
    'suivie d’une autre archive': Buffer.concat([
      wide,
      craftZip([{ content: Buffer.from('rien') }]),
    ]),
    'imbriquée, membre trop gros': craftZip([{ content: oversized }]),
    'imbriquée, zip64': craftZip([{ content: wide }]),
    'imbriquée sans compression, zip64': craftZip([{ content: wide, method: 0 }]),
    'imbriquée deux fois, membre trop gros': craftZip([
      { content: craftZip([{ content: oversized }]) },
    ]),
    'précédée d’autres octets, zip64': Buffer.concat([Buffer.from('bonjour bonjour\n'), wide]),
  };
}

/**
 * Ce que ClamAV déclare sain sans l'avoir lu, et qu'il reconnaît une fois l'entrée donnée à part (D-131) : `witness`
 * est le contenu caché, dans une archive loin de la fin d'un autre contenu.
 */
export function buried(witness: Uint8Array): Record<string, Buffer> {
  const late = craftZip([{ content: witness, descriptor: 32 }]);
  const ordinary = craftZip([{ content: witness }]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0]);
  const filler = Buffer.alloc(4096, 7);
  const far = Buffer.alloc(300_000, 5);
  const inside = (start: Uint8Array, zip: Buffer) => Buffer.concat([start, filler, zip, far]);
  return {
    'tailles tardives dans une photo': inside(jpeg, late),
    'tailles tardives dans un PDF': inside(Buffer.from('%PDF-1.4\n'), late),
    'tailles tardives dans un programme': inside(Buffer.from('MZ'), late),
    'tailles tardives dans un texte': inside(Buffer.from('bonjour bonjour\n'), late),
    'archive ordinaire derrière un gzip': inside(gzipSync(Buffer.from('a')), ordinary),
    'archive ordinaire derrière un tar': inside(tarHead(), ordinary),
    'archive ordinaire derrière un mp3': inside(Buffer.from('ID3\u0003\0\0\0\0\0\0'), ordinary),
    'archive ordinaire dans un programme que clamd prend pour un tar': (() => {
      const bytes = inside(Buffer.from('MZ'), ordinary);
      bytes.write('ustar', 257);
      return bytes;
    })(),
    'tailles tardives, au bout d’un programme': Buffer.concat([Buffer.from('MZ'), filler, late]),
  };
}
