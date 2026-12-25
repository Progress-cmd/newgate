// Archives ZIP faites à la main, y compris de travers, pour éprouver l'antivirus et la seconde lecture (D-122).
import { crc32, deflateRawSync } from 'node:zlib';

export interface CraftedEntry {
  name?: string;
  content: Uint8Array;
  method?: number;
  /** Octets écrits à la place du contenu compressé. */
  data?: Uint8Array;
  flags?: number;
  /** Champs de l'en-tête local ou de la table, s'ils mentent. */
  local?: { method?: number; flags?: number; size?: number; packed?: number; extra?: Uint8Array };
  central?: { method?: number; flags?: number; size?: number; packed?: number; crc?: number };
  /** Descripteur placé après les données : 32 bits, ou 64 bits. */
  descriptor?: 32 | 64;
}

export interface CraftedZip {
  prefix?: Uint8Array;
  /** Octets cachés entre la dernière entrée et la table. */
  gap?: Uint8Array;
  comment?: Uint8Array;
  trailing?: Uint8Array;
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
    central.writeUInt32LE(at, 42);
    table.push(central, name);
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
  end.writeUInt32LE(
    table.reduce((n, p) => n + p.length, 0),
    12,
  );
  end.writeUInt32LE(how.tableAt ?? at, 16);
  end.writeUInt16LE(comment.length, 20);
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
