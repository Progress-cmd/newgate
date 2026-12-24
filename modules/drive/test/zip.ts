// Lecture minimale d'une archive ZIP (méthodes « stockée » et « deflate »), pour inspecter les modèles
// de documents sans dépendance. Les noms et la taille sont ceux du répertoire central.
import { inflateRawSync } from 'node:zlib';

export interface ZipEntry {
  name: string;
  data: Buffer;
  /** Date de modification, au format MS-DOS (0x0021 : 1er janvier 1980). */
  dosDate: number;
  /** Heure de modification, au format MS-DOS : heures, minutes, secondes par deux. */
  dosTime: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** Entrées de l'archive, dans l'ordre du répertoire central. Lève une erreur si elle est malformée. */
export function readZip(archive: Uint8Array): ZipEntry[] {
  const zip = Buffer.from(archive);
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== EOCD_SIGNATURE) eocd -= 1;
  if (eocd < 0) throw new Error('fin de répertoire central introuvable');
  const count = zip.readUInt16LE(eocd + 10);
  let at = zip.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(at) !== CENTRAL_SIGNATURE) throw new Error('répertoire central corrompu');
    const method = zip.readUInt16LE(at + 10);
    const compressed = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    if (zip.readUInt32LE(local) !== LOCAL_SIGNATURE) throw new Error(`entrée ${name} corrompue`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + compressed);
    if (method !== 0 && method !== 8) throw new Error(`méthode ${String(method)} non gérée`);
    entries.push({
      name,
      data: method === 0 ? raw : inflateRawSync(raw),
      dosDate: zip.readUInt16LE(at + 14),
      dosTime: zip.readUInt16LE(at + 12),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}
