// ZIP sans compression, en mémoire, dont l'antivirus lit chaque entrée (D-126).
import { crc32 } from 'node:zlib';

/** Réunit des contenus dans un ZIP, sans les compresser. */
export function storedZip(contents: readonly Uint8Array[]): Buffer {
  const parts: Uint8Array[] = [];
  const table: Buffer[] = [];
  let at = 0;
  contents.forEach((content, index) => {
    const name = Buffer.from(String(index));
    const told = Buffer.alloc(26);
    told.writeUInt16LE(20, 0);
    told.writeUInt32LE(crc32(content), 10);
    told.writeUInt32LE(content.length, 14);
    told.writeUInt32LE(content.length, 18);
    told.writeUInt16LE(name.length, 22);
    const line = Buffer.alloc(46);
    line.writeUInt32LE(0x02014b50, 0);
    line.writeUInt16LE(20, 4);
    told.copy(line, 6);
    line.writeUInt32LE(at, 42);
    table.push(line, name);
    for (const part of [Buffer.from('PK\u0003\u0004', 'latin1'), told, name, content]) {
      parts.push(part);
      at += part.length;
    }
  });
  const lines = Buffer.concat(table);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(contents.length, 8);
  end.writeUInt16LE(contents.length, 10);
  end.writeUInt32LE(lines.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, lines, end]);
}
