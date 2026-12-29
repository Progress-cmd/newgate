// Seconde lecture d'un contenu que l'antivirus a déclaré sain (D-122). ClamAV saute sans le dire les parties d'un ZIP
// qu'il ne sait pas lire (`docs/notes/clamav-pdfjs-1.3.md`, F4). Plutôt que de chercher ces cas un à un, on n'admet
// qu'une archive lue du premier au dernier octet, où tout concorde, archives imbriquées comprises. Word, Excel et
// PowerPoint sont des ZIP. Lecture en flux : la mémoire ne dépend pas de la taille.
import { crc32, createInflateRaw } from 'node:zlib';
import { createEntryNames, createMacroFinder } from '../domain/macros.ts';
import type { ScanReason } from '../domain/scan.ts';
import { inflateWhatCan } from './partial-inflate.ts';
import { readTarHeader, startsLikeAnother, TAR_BLOCK } from './tar-header.ts';

export interface ReadThroughLimits {
  /** Taille d'un membre à partir de laquelle l'antivirus le saute (`MaxFileSize`). */
  maxEntryBytes: number;
  /** Total décompressé, archives imbriquées comprises. */
  maxTotalBytes: number;
}

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const DESCRIPTOR = 0x08074b50;
const END = 0x06054b50;
const END64 = 0x06064b50;
const LOCATOR64 = 0x07064b50;
const LOCAL_BYTES = 30;
const CENTRAL_BYTES = 46;
const END_BYTES = 22;
const LOCATOR64_BYTES = 20;
const ZIP64_FIELD = 0x0001;
const IN_ZIP64 = 0xffffffff;
const ENCRYPTED = 1;
const LATE_SIZES = 8;
/** Niveau de compression, tailles après les données, noms en UTF-8 : avec un autre indicateur, l'antivirus saute. */
const KNOWN_FLAGS = 0x0002 | 0x0004 | LATE_SIZES | 0x0800;
const STORE = 0;
const DEFLATE = 8;
const MAX_ENTRIES = 10_000;
const MAX_NESTING = 8;
/** Signatures de fin d'archive regardées au bout d'un contenu rangé dans une archive. */
const MAX_ENDS = 64;
/** En-têtes d'entrée relus dans un contenu qui n'est pas un ZIP, et lignes de ses tables. */
const MAX_PLACES = MAX_ENTRIES;
/** Tables suivies dans un contenu qui n'est pas un ZIP : chacune peut coûter une demande au stockage. */
const MAX_TABLES = 2000;
/** Une entrée abîmée, avant et après décompression : gardée en mémoire, et décompressée sans rendre la main. */
const MAX_BROKEN_BYTES = 4 * 2 ** 20;
/** Toutes celles d'un contenu, avant et après décompression. */
const MAX_BROKEN_TOTAL = 16 * 2 ** 20;
const MAX_BROKEN_ENTRIES = 1000;
/** Lu d'avance pour de petites entrées voisines, plutôt qu'une demande au stockage pour chacune. */
const BLOCK_BYTES = 2 ** 20;
/** En-têtes étendus de tous les tar d'un contenu, gardés en mémoire pour l'antivirus. */
const MAX_APART_BYTES = 2 ** 20;

const signed = (signature: number): Buffer => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(signature);
  return bytes;
};
const CENTRAL_MARK = signed(CENTRAL);
const DESCRIPTOR_MARK = signed(DESCRIPTOR);
const END_MARK = signed(END);
const LOCATOR64_MARK = signed(LOCATOR64);

/** Ce qui empêche de dire que tout a été lu. */
class NotReadError extends Error {
  readonly reason: ScanReason;
  constructor(reason: ScanReason = 'limits') {
    super(`contenu non lu en entier (${reason})`);
    this.name = 'NotReadError';
    this.reason = reason;
  }
}

/** Le contenu commence comme un ZIP. */
function looksLikeArchive(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  const signature = Buffer.from(head.buffer, head.byteOffset, 4).readUInt32LE(0);
  return [LOCAL, CENTRAL, DESCRIPTOR, END, END64].includes(signature);
}

/**
 * Signatures que ClamAV regarde à place fixe, avant celles du début (relevé dans la version 1.4.7 et ses signatures
 * officielles) : un ZIP, un gzip ou un mail qui en porte une passe pour un tar, un disque ou un document coréen, et il
 * n'en lit rien (D-131, D-132).
 */
const TAR_SIGN = [257, 'ustar'] as const;
const OTHER_SIGNS = [
  [512, 'EFI PART'],
  [4, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'],
] as const;
/** Ce qu'il faut du début d'un contenu pour les voir. */
export const SIGNS_BYTES = 520;

/**
 * Ce que ClamAV croit lire. Un disque ou un document coréen n'est jamais admis : il n'en lit que des morceaux. Un tar
 * l'est s'il se lit en entier, et si rien ne le fait passer pour autre chose.
 */
function takenFor(start: Uint8Array): 'tar' | 'other' | null {
  const bytes = Buffer.from(start.buffer, start.byteOffset, Math.min(start.length, SIGNS_BYTES));
  const has = ([at, sign]: readonly [number, string]): boolean =>
    bytes.toString('latin1', at, at + sign.length) === sign;
  if (OTHER_SIGNS.some(has)) return 'other';
  if (!has(TAR_SIGN)) return null;
  return looksLikeArchive(bytes) || startsLikeAnother(bytes) ? 'other' : 'tar';
}

/**
 * Fin d'un contenu où des logiciels cherchent la fin d'une archive : son dernier bloc, le plus long commentaire, et
 * autant d'octets étrangers derrière.
 */
const TAIL_BYTES = END_BYTES + 2 * 0xffff;

interface ArchiveEnd {
  /** Place de la table dans le contenu, d'après sa taille annoncée. */
  table: number;
  /** Premier octet de l'archive, si les positions annoncées partent d'elle. */
  start: number;
}

/** La fin d'archive placée à `at` dans un morceau de contenu, qui commence à `from`. Null : coupée. */
function archiveEnd(part: Buffer, at: number, from: number): ArchiveEnd | null {
  if (at + END_BYTES > part.length) return null;
  // Fin en zip64 : l'antivirus et les logiciels ne la cherchent pas au même endroit.
  if (at >= LOCATOR64_BYTES && part.readUInt32LE(at - LOCATOR64_BYTES) === LOCATOR64) {
    throw new NotReadError();
  }
  const table = from + at - part.readUInt32LE(at + 12);
  return { table, start: table - part.readUInt32LE(at + 16) };
}

/** Des entrées ou une table rendent plausible la fin placée à `at`, sans regarder à la place annoncée. */
function isPlausible(tail: Buffer, at: number): boolean {
  const firstLine = tail.indexOf(CENTRAL_MARK);
  const count = tail.readUInt16LE(at + 10);
  return (
    (firstLine >= 0 && firstLine < at) ||
    (tail.readUInt32LE(at + 4) === 0 && count > 0 && tail.readUInt16LE(at + 8) === count)
  );
}

/** Octets lus dans l'ordre, avec retour en arrière sur le dernier morceau. */
class Bytes {
  readonly #source: AsyncIterator<Uint8Array>;
  /** Reçus ou remis, pas encore lus, dans l'ordre. */
  readonly #held: Buffer[] = [];
  /** Octets déjà rendus. */
  position = 0;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  /** Morceau suivant, de `max` octets au plus ; null à la fin. */
  async some(max = Infinity): Promise<Buffer | null> {
    let first = this.#held.shift();
    while (first === undefined || first.length === 0) {
      const next = await this.#source.next();
      if (next.done === true) return null;
      const { value } = next;
      first = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    const bytes = first.subarray(0, max);
    if (bytes.length < first.length) this.#held.unshift(first.subarray(bytes.length));
    this.position += bytes.length;
    return bytes;
  }

  /** Remet des octets à lire. */
  back(bytes: Buffer): void {
    if (bytes.length === 0) return;
    this.#held.unshift(bytes);
    this.position -= bytes.length;
  }

  /** `length` octets, ou moins si le contenu s'arrête avant. */
  async upTo(length: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let missing = length;
    while (missing > 0) {
      const part = await this.some(missing);
      if (part === null) break;
      parts.push(part);
      missing -= part.length;
    }
    return parts.length === 1 && parts[0] !== undefined ? parts[0] : Buffer.concat(parts);
  }

  async exactly(length: number): Promise<Buffer> {
    const bytes = await this.upTo(length);
    if (bytes.length !== length) throw new NotReadError();
    return bytes;
  }

  /** Arrête la source : ce qui reste ne sera pas lu. */
  async close(): Promise<void> {
    await this.#source.return?.();
  }
}

async function* stored(bytes: Bytes, length: number): AsyncGenerator<Buffer> {
  let left = length;
  while (left > 0) {
    const part = await bytes.some(left);
    if (part === null) throw new NotReadError();
    left -= part.length;
    yield part;
  }
}

/**
 * Contenu rangé tel quel dont les tailles ne viennent qu'après lui (documents protégés de LibreOffice) : il s'arrête au
 * premier descripteur qui annonce exactement ce qui a été lu. L'empreinte et la table le confirment ensuite.
 */
async function* untilDescriptor(bytes: Bytes, wide: boolean): AsyncGenerator<Buffer> {
  const length = 8 + (wide ? 16 : 8);
  let held: Buffer = Buffer.alloc(0);
  let passed = 0;
  const tells = (at: number): boolean => {
    const [packed, size] = wide
      ? [held.readBigUInt64LE(at + 8), held.readBigUInt64LE(at + 16)]
      : [held.readUInt32LE(at + 8), held.readUInt32LE(at + 12)];
    return Number(packed) === passed + at && Number(size) === passed + at;
  };
  for (;;) {
    const part = await bytes.some();
    if (part === null) throw new NotReadError();
    held = Buffer.concat([held, part]);
    let at = held.indexOf(DESCRIPTOR_MARK);
    while (at >= 0 && at + length <= held.length && !tells(at)) {
      at = held.indexOf(DESCRIPTOR_MARK, at + 1);
    }
    const found = at >= 0 && at + length <= held.length;
    const sure = at >= 0 ? at : Math.max(0, held.length - DESCRIPTOR_MARK.length + 1);
    const ready = held.subarray(0, sure);
    held = held.subarray(sure);
    passed += sure;
    if (found) bytes.back(held);
    if (ready.length > 0) yield ready;
    if (found) return;
  }
}

const FED_BYTES = 65_536;

/** Décompresse un flux deflate, et rend à `bytes` ce qui le suit. */
async function* inflated(bytes: Bytes): AsyncGenerator<Buffer> {
  const engine = createInflateRaw();
  let over = false;
  const source: { error: Error | null } = { error: null };
  const ended = new Promise<void>((resolve) => {
    const finish = () => {
      over = true;
      resolve();
    };
    engine.once('end', finish).once('error', finish).once('close', finish);
  });
  let fed = 0;
  /** Confié au moteur, pas encore consommé : après la fin du flux, il accepte encore un morceau sans le lire. */
  let held: Buffer = Buffer.alloc(0);
  const unread = () => held.subarray(held.length - (fed - engine.bytesWritten));
  const feeding = (async () => {
    // `over` change pendant les attentes.
    const stopped = () => over;
    while (!stopped()) {
      // Par petits morceaux : ce qui suit la fin du flux est recopié, puis rendu.
      const part = await bytes.some(FED_BYTES);
      if (part === null) {
        engine.end();
        return;
      }
      if (stopped()) {
        bytes.back(part);
        return;
      }
      held = Buffer.concat([unread(), part]);
      fed += part.length;
      // Sans rappel quand le flux compressé finit au milieu du morceau : l'événement de fin prend le relais.
      await Promise.race([
        new Promise<void>((resolve) => {
          engine.write(part, () => {
            resolve();
          });
        }),
        ended,
      ]);
    }
  })().catch((error: unknown) => {
    source.error = error instanceof Error ? error : new Error('lecture impossible');
    engine.destroy(source.error);
  });
  try {
    for await (const part of engine) yield part as Buffer;
    await feeding;
    // La source peut tomber après la fin du flux compressé : ce qui suit manquerait, et passerait pour un verdict.
    if (source.error !== null) throw source.error;
    bytes.back(unread());
  } catch (error) {
    await feeding;
    if (source.error !== null) throw source.error;
    // Une erreur de zlib dit que les données ne sont pas celles annoncées ; les autres viennent du lecteur.
    const code = (error as { code?: unknown }).code;
    throw typeof code === 'string' && code.startsWith('Z_') ? new NotReadError() : error;
  } finally {
    engine.destroy();
  }
}

interface Entry {
  method: number;
  packed: number;
  size: number;
  crc: number;
}

/** Une entrée lue jusqu'au bout. */
interface ReadEntry extends Entry {
  /** Premier octet de ses données, dans ce qui a été lu. */
  data: number;
  byChance: boolean;
  /** Ses tailles venaient après ses données, et ce que son en-tête en disait quand même. */
  late: { packed: number; size: number } | null;
}

/** Champs d'une extension ZIP, ou null s'ils débordent. */
function zip64Field(extra: Buffer): Buffer | null {
  for (let at = 0; at + 4 <= extra.length;) {
    const length = extra.readUInt16LE(at + 2);
    if (extra.readUInt16LE(at) === ZIP64_FIELD) return extra.subarray(at + 4, at + 4 + length);
    at += 4 + length;
  }
  return null;
}

/**
 * La signature au hasard des octets d'un programme. 7-Zip, qui cherche une première entrée n'importe où, passe son
 * chemin si l'en-tête est tout à zéro, si le nom contient un octet nul suivi d'autre chose, ou si un champ de
 * l'extension déborde alors que le nom est vide ou qu'il reste plus de 512 octets (mesuré avec la version 26). `head` :
 * l'en-tête après sa signature.
 */
function isByChance(head: Buffer, name: Buffer, extra: Buffer): boolean {
  if (head.every((byte) => byte === 0)) return true;
  const firstNul = name.indexOf(0);
  if (firstNul >= 0 && name.subarray(firstNul).some((byte) => byte !== 0)) return true;
  for (let at = 0; at + 4 <= extra.length;) {
    const left = extra.length - at - 4;
    const length = extra.readUInt16LE(at + 2);
    if (length > left) return name.length === 0 || left > 512;
    at += 4 + length;
  }
  return false;
}

class Reader {
  readonly #limits: ReadThroughLimits;
  #total = 0;
  #entries = 0;
  readonly #onMacros: () => void;
  readonly #zipsElsewhere: boolean;
  readonly #apart: Buffer[] = [];
  #apartBytes = 0;

  /** `zipsElsewhere` : les ZIP rangés dans un tar sont relus par ailleurs (`RawContent`). */
  constructor(limits: ReadThroughLimits, onMacros: () => void, zipsElsewhere = false) {
    this.#limits = limits;
    this.#onMacros = onMacros;
    this.#zipsElsewhere = zipsElsewhere;
  }

  /** Les en-têtes étendus des tar lus, mis bout à bout : l'antivirus les saute. */
  apart(): Buffer {
    const bytes = Buffer.concat(this.#apart);
    // Un lecteur de PDF accepte un document qui commence un peu plus loin ; et le tout ne doit tromper personne.
    if (takenFor(bytes) !== null || bytes.includes('%PDF-')) throw new NotReadError();
    return bytes;
  }

  /** Lit un contenu jusqu'au bout ; lève NotReadError si c'est un ZIP ou un tar qui ne se lit pas en entier. */
  async content(source: AsyncIterable<Uint8Array>, depth: number): Promise<void> {
    const bytes = new Bytes(source);
    try {
      const start = await bytes.upTo(SIGNS_BYTES);
      bytes.back(start);
      const taken = takenFor(start);
      if (taken === 'other') throw new NotReadError();
      const isZip = looksLikeArchive(start) && !this.#zipsElsewhere;
      if ((isZip || taken === 'tar') && depth > MAX_NESTING) throw new NotReadError();
      if (taken === 'tar') await this.#tar(bytes, depth);
      else if (isZip) await this.#archive(bytes, depth);
      else await this.#other(bytes);
    } finally {
      await bytes.close();
    }
  }

  /** Un tar, de son premier octet à son dernier, comme ClamAV le lit. */
  async #tar(bytes: Bytes, depth: number): Promise<void> {
    let block = await bytes.upTo(TAR_BLOCK);
    // Des logiciels s'arrêtent sans bloc de fin.
    for (; block.length > 0; block = await bytes.upTo(TAR_BLOCK)) {
      const header = block.length === TAR_BLOCK ? readTarHeader(block) : null;
      if (header === null) throw new NotReadError();
      if (header.kind === 'end') break;
      if (header.kind === 'empty') continue;
      const { size } = header;
      if (header.kind === 'apart') await this.#keepApart(bytes, size);
      else await this.#tarFile(bytes, size, depth);
      const padding = await bytes.exactly((TAR_BLOCK - (size % TAR_BLOCK)) % TAR_BLOCK);
      if (padding.some((byte) => byte !== 0)) throw new NotReadError();
    }
    for (let part = await bytes.some(); part !== null; part = await bytes.some()) {
      if (part.some((byte) => byte !== 0)) throw new NotReadError();
    }
  }

  async #tarFile(bytes: Bytes, size: number, depth: number): Promise<void> {
    this.#entries += 1;
    this.#total += size;
    if (
      this.#entries > MAX_ENTRIES ||
      size >= this.#limits.maxEntryBytes ||
      this.#total > this.#limits.maxTotalBytes
    ) {
      throw new NotReadError();
    }
    await this.content(stored(bytes, size), depth + 1);
  }

  async #keepApart(bytes: Bytes, size: number): Promise<void> {
    this.#apartBytes += size;
    if (this.#apartBytes > MAX_APART_BYTES) throw new NotReadError();
    const data = await bytes.exactly(size);
    // Une taille redéfinie : les autres logiciels la suivent, pas l'antivirus.
    if (/(^|\n)\d+ size=/.test(data.toString('latin1'))) throw new NotReadError();
    // Copie : une tranche garderait tout le morceau lu.
    this.#apart.push(Buffer.from(data));
  }

  /** Autre contenu, dans une archive : un ZIP accroché à sa fin ne peut pas être relu, il faudrait revenir en arrière. */
  async #other(bytes: Bytes): Promise<void> {
    if (this.#zipsElsewhere) {
      while ((await bytes.some()) !== null);
      return;
    }
    const parts: Buffer[] = [];
    let kept = 0;
    for (let part = await bytes.some(); part !== null; part = await bytes.some()) {
      parts.push(part);
      kept += part.length;
      for (let first = parts[0]; first !== undefined && kept - first.length >= TAIL_BYTES;) {
        kept -= first.length;
        parts.shift();
        first = parts[0];
      }
    }
    const from = bytes.position - kept;
    const tail = Buffer.concat(parts);
    let ends = 0;
    for (let at = tail.indexOf(END_MARK); at >= 0; at = tail.indexOf(END_MARK, at + 1)) {
      const end = archiveEnd(tail, at, from);
      if (end === null) break;
      ends += 1;
      if (ends > MAX_ENDS || isPlausible(tail, at)) throw new NotReadError();
      const { table } = end;
      if (table < 0) continue;
      if (table < from || tail.indexOf(CENTRAL_MARK, table - from) === table - from) {
        throw new NotReadError();
      }
    }
  }

  /** Une archive, de son premier octet à son dernier : rien avant, rien après, rien entre. */
  async #archive(bytes: Bytes, depth: number): Promise<void> {
    const found = new Map<number, Entry>();
    const names = createEntryNames();
    let signature: number;
    for (;;) {
      const at = bytes.position;
      signature = (await bytes.exactly(4)).readUInt32LE(0);
      if (signature !== LOCAL) break;
      this.#entries += 1;
      if (this.#entries > MAX_ENTRIES) throw new NotReadError();
      found.set(at, await this.#entry(bytes, depth, names.see));
    }
    if (names.found()) this.#onMacros();
    const count = found.size;
    const tableAt = bytes.position - 4;
    for (; signature === CENTRAL; signature = (await bytes.exactly(4)).readUInt32LE(0)) {
      const line = await readTableLine(bytes);
      matchLine(line, found.get(line.at));
      found.delete(line.at);
    }
    // Une entrée absente de la table ne serait vue que de certains logiciels.
    if (found.size > 0) throw new NotReadError();
    // Une fin en zip64 renvoie à un autre endroit, que tous les logiciels ne lisent pas : jamais admise.
    if (signature !== END) throw new NotReadError();
    const tableBytes = bytes.position - 4 - tableAt;
    const end = await bytes.exactly(END_BYTES - 4);
    const comment = await bytes.exactly(end.readUInt16LE(16));
    if (
      end.readUInt32LE(0) !== 0 ||
      end.readUInt16LE(4) !== count ||
      end.readUInt16LE(6) !== count ||
      end.readUInt32LE(8) !== tableBytes ||
      end.readUInt32LE(12) !== tableAt ||
      // Une seconde fin, que d'autres logiciels prendraient pour la vraie.
      Buffer.concat([end, comment]).includes(END_MARK)
    ) {
      throw new NotReadError();
    }
    if ((await bytes.some()) !== null) throw new NotReadError();
  }

  /** Une entrée hors de toute archive, après sa signature : lue et vérifiée comme si elle en était une. */
  async entryAlone(bytes: Bytes, see: (name: string) => void): Promise<ReadEntry> {
    this.#entries += 1;
    if (this.#entries > MAX_ENTRIES) throw new NotReadError();
    return this.#entry(bytes, 0, see);
  }

  /** Une entrée, après sa signature : en-tête, contenu relu et vérifié, descripteur. */
  async #entry(bytes: Bytes, depth: number, see: (name: string) => void): Promise<ReadEntry> {
    const head = await bytes.exactly(LOCAL_BYTES - 4);
    const flags = head.readUInt16LE(2);
    const method = head.readUInt16LE(4);
    if ((flags & ENCRYPTED) !== 0) throw new NotReadError('encrypted');
    if ((flags & ~KNOWN_FLAGS) !== 0) throw new NotReadError();
    if (method !== STORE && method !== DEFLATE) throw new NotReadError();
    const late = (flags & LATE_SIZES) !== 0;
    const packed = head.readUInt32LE(14);
    const size = head.readUInt32LE(18);
    // Tailles renvoyées à l'extension zip64 : l'antivirus saute l'entrée, sauf si un descripteur les redit.
    if (!late && (packed === IN_ZIP64 || size === IN_ZIP64)) throw new NotReadError();

    const names = await bytes.exactly(head.readUInt16LE(22) + head.readUInt16LE(24));
    const extra = names.subarray(head.readUInt16LE(22));
    const name = names.toString('utf8', 0, head.readUInt16LE(22));
    see(name);
    const macros = createMacroFinder(name);
    const start = bytes.position;
    const wide = zip64Field(extra) !== null;
    let data: AsyncGenerator<Buffer>;
    if (method === DEFLATE) data = inflated(bytes);
    else if (late && packed === 0) data = untilDescriptor(bytes, wide);
    else data = stored(bytes, packed);
    let crc = 0;
    let read = 0;
    const checked = async function* (this: Reader): AsyncGenerator<Buffer> {
      for await (const part of data) {
        read += part.length;
        this.#total += part.length;
        if (read >= this.#limits.maxEntryBytes || this.#total > this.#limits.maxTotalBytes) {
          throw new NotReadError();
        }
        crc = crc32(part, crc);
        macros.push(part);
        yield part;
      }
    };
    await this.content(checked.call(this), depth + 1);
    if (macros.found()) this.#onMacros();
    const real = { method, packed: bytes.position - start, size: read, crc };

    let told = { packed, size, crc: head.readUInt32LE(10) };
    if (late) {
      // Signature facultative, empreinte, puis les deux tailles sur 32 ou 64 bits.
      let after = await bytes.exactly(4);
      if (after.readUInt32LE(0) === DESCRIPTOR) after = await bytes.exactly(4);
      const sizes = await bytes.exactly(wide ? 16 : 8);
      told = {
        crc: after.readUInt32LE(0),
        packed: wide ? Number(sizes.readBigUInt64LE(0)) : sizes.readUInt32LE(0),
        size: wide ? Number(sizes.readBigUInt64LE(8)) : sizes.readUInt32LE(4),
      };
    }
    if (told.packed !== real.packed || told.size !== real.size || told.crc !== real.crc) {
      throw new NotReadError();
    }
    return {
      ...real,
      data: start,
      byChance: isByChance(head, names.subarray(0, head.readUInt16LE(22)), extra),
      late: late ? { packed, size } : null,
    };
  }
}

interface TableLine extends Entry {
  flags: number;
  /** Place annoncée de l'entrée. */
  at: number;
}

/** Une ligne de la table, après sa signature. */
async function readTableLine(bytes: Bytes): Promise<TableLine> {
  const line = await bytes.exactly(CENTRAL_BYTES - 4);
  const lengths = [24, 26, 28].map((at) => line.readUInt16LE(at));
  const rest = await bytes.exactly(lengths.reduce((sum, length) => sum + length, 0));
  // Une fin d'archive cachée dans une ligne, que d'autres logiciels trouveraient avant la vraie.
  const whole = Buffer.concat([line, rest]);
  if (whole.includes(LOCATOR64_MARK) || whole.includes(END_MARK)) throw new NotReadError();
  const packed = line.readUInt32LE(16);
  const size = line.readUInt32LE(20);
  const at = line.readUInt32LE(38);
  // Valeurs renvoyées à l'extension zip64 : l'antivirus saute l'entrée.
  if ([packed, size, at].includes(IN_ZIP64)) throw new NotReadError();
  const [flags, method, crc] = [line.readUInt16LE(4), line.readUInt16LE(6), line.readUInt32LE(12)];
  return { flags, method, crc, packed, size, at };
}

/** La ligne décrit exactement cette entrée, qui a été lue. */
function matchLine(line: TableLine, entry: Entry | undefined): void {
  if (
    entry?.method !== line.method ||
    entry.crc !== line.crc ||
    entry.packed !== line.packed ||
    entry.size !== line.size ||
    (line.flags & ~KNOWN_FLAGS) !== 0
  ) {
    throw new NotReadError();
  }
}

/** Un contenu à relire, dans l'ordre et par morceaux. */
export interface Readable {
  /** Ses premiers octets, `SIGNS_BYTES` au moins s'il en a autant. */
  head: Uint8Array;
  size: number;
  /** Où un ZIP peut s'y trouver (`createZipFinder`), ou null si c'est à trop d'endroits. */
  marks: ZipMarks | null;
  /** Ses octets de `start` à `end` compris. */
  open(range: { start: number; end: number }): Promise<AsyncIterable<Uint8Array>>;
}

/** Une plage du contenu. Rendue plus courte qu'annoncé, c'est une panne, pas un verdict. */
async function* ranged(source: Readable, start: number, end: number): AsyncGenerator<Uint8Array> {
  let left = end - start + 1;
  for await (const part of await source.open({ start, end })) {
    left -= part.length;
    yield part;
  }
  if (left !== 0) throw new Error('contenu rendu incomplet');
}

async function readRange(source: Readable, start: number, length: number): Promise<Buffer> {
  // Une plage vide ne se demande pas : S3 répondrait par une erreur.
  if (length === 0) return Buffer.alloc(0);
  const bytes = new Bytes(ranged(source, start, start + length - 1));
  try {
    return await bytes.upTo(length);
  } finally {
    await bytes.close();
  }
}

const LOCAL_MARK = signed(LOCAL);

async function withBytes<T>(
  source: Readable,
  [start, end]: [number, number],
  read: (bytes: Bytes) => Promise<T>,
): Promise<T> {
  const bytes = new Bytes(ranged(source, start, end));
  try {
    return await read(bytes);
  } finally {
    await bytes.close();
  }
}

/** Méthodes de compression et de chiffrement définies par le format (APPNOTE 4.4.5). */
function isKnownMethod(method: number): boolean {
  return method <= 20 || (method >= 92 && method <= 99);
}

/** En-tête d'une entrée, tel qu'annoncé. */
interface Announced extends Entry {
  flags: number;
  name: string;
  byChance: boolean;
  /** Premier octet de ses données. */
  data: number;
}

async function readHeader(
  size: number,
  read: (start: number, length: number) => Promise<Buffer>,
  at: number,
): Promise<Announced | null> {
  if (at + LOCAL_BYTES > size) return null;
  const head = Buffer.from(await read(at, LOCAL_BYTES));
  const nameBytes = head.readUInt16LE(26);
  const data = at + LOCAL_BYTES + nameBytes + head.readUInt16LE(28);
  if (data > size) return null;
  // Copie : une tranche de ce qui est lu d'avance ne survivrait pas à la lecture suivante.
  const name = Buffer.from(await read(at + LOCAL_BYTES, nameBytes));
  const extra = await read(at + LOCAL_BYTES + nameBytes, head.readUInt16LE(28));
  return {
    flags: head.readUInt16LE(6),
    method: head.readUInt16LE(8),
    crc: head.readUInt32LE(14),
    packed: head.readUInt32LE(18),
    size: head.readUInt32LE(22),
    name: name.toString('utf8'),
    byChance: isByChance(head.subarray(4), name, extra),
    data,
  };
}

/** Les places où une entrée d'archive, et la fin d'une table, peuvent commencer dans un contenu. */
export interface ZipMarks {
  headers: readonly number[];
  ends: readonly number[];
}

/**
 * Relève ces places au passage, morceau par morceau : pendant la première lecture du contenu, pour ne pas le relire en
 * entier. Null : trop pour être toutes suivies.
 */
export function createZipFinder(): {
  push: (chunk: Uint8Array) => void;
  marks: () => ZipMarks | null;
} {
  const headers: number[] = [];
  const ends: number[] = [];
  const overlap = LOCAL_MARK.length - 1;
  let tail: Buffer = Buffer.alloc(0);
  let passed = 0;
  let tooMany = false;
  const search = (bytes: Buffer, from: number): void => {
    for (const [mark, places] of [
      [LOCAL_MARK, headers],
      [END_MARK, ends],
    ] as const) {
      for (let i = bytes.indexOf(mark); i >= 0 && !tooMany; i = bytes.indexOf(mark, i + 1)) {
        if (places.length === MAX_PLACES) tooMany = true;
        else places.push(from + i);
      }
    }
  };
  return {
    push(chunk) {
      const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      // À cheval sur deux morceaux d'abord : les places restent dans l'ordre.
      const joint = Buffer.concat([tail, bytes.subarray(0, overlap)]);
      search(joint, passed - tail.length);
      search(bytes, passed);
      passed += bytes.length;
      // Copie : une tranche garderait tout le morceau en mémoire.
      tail = Buffer.from(
        bytes.length >= overlap ? bytes.subarray(-overlap) : joint.subarray(-overlap),
      );
    },
    marks: () => (tooMany ? null : { headers, ends }),
  };
}

/** Ce qu'un logiciel saurait extraire et que l'antivirus n'a pas lu (D-126). */
export interface Fragment {
  size: number;
  open(): Promise<AsyncIterable<Uint8Array>>;
}

/** Ce que la seconde lecture signale au passage. */
export interface ReadAgainHooks {
  /** Une archive porte des macros (D-125) ; le contenu lui-même, hors archive, n'est pas regardé. */
  onMacros?: () => void;
  /**
   * Fait lire un morceau à l'antivirus avant de dire le contenu sain. Faux : il n'est pas sain, inutile de continuer.
   * Sans ce crochet, un contenu qui en porte est refusé.
   */
  onFragment?: (fragment: Fragment) => Promise<boolean>;
}

/** Un morceau n'est pas sain : la lecture s'arrête là. */
class StoppedError extends Error {}

async function give(fragment: Fragment, hooks: ReadAgainHooks): Promise<void> {
  if (fragment.size === 0) return;
  if (hooks.onFragment === undefined) throw new NotReadError();
  if (!(await hooks.onFragment(fragment))) throw new StoppedError();
}

/**
 * Contenu qui n'est pas un ZIP, et qui peut en porter : programme, image disque, archive d'un autre genre, ancien
 * document Office dont les secteurs sont dans le désordre (D-126), ou photo à laquelle on en a accroché un (D-131).
 * L'antivirus n'y lit pas tout. Or un logiciel de décompression ouvre le fichier brut, en suivant une table (`unzip`) ou
 * les en-têtes un à un, où qu'ils soient (7-Zip) : chaque en-tête est donc relu ici, et ce que l'antivirus aurait sauté
 * (entrée coupée, tailles tardives) lui est donné à part, un morceau à la fois.
 */
class RawContent {
  readonly #source: Readable;
  readonly #reader: Reader;
  readonly #limits: ReadThroughLimits;
  readonly #hooks: ReadAgainHooks;
  /** Places de tous les en-têtes, et les entrées qu'ils décrivent, à qui les lignes d'une table se comparent. */
  #places: ReadonlySet<number> = new Set();
  readonly #entries = new Map<number, Entry>();
  /** Une signature au hasard, que personne n'a su lire. */
  #chance = false;
  /** Une entrée d'où 7-Zip pourrait partir, ou une table. */
  #entry = false;
  /** Octets encore permis : les mêmes, relus depuis des en-têtes différents, coûteraient sans rien apprendre. */
  #left: number;
  /** Lu d'avance : les entrées se suivent de près, et chacune coûterait sinon une demande au stockage. */
  #block: { from: number; bytes: Buffer } = { from: 0, bytes: Buffer.alloc(0) };
  #broken = 0;
  #brokenBytes = 0;
  #lines = 0;

  constructor(source: Readable, reader: Reader, limits: ReadThroughLimits, hooks: ReadAgainHooks) {
    this.#source = source;
    this.#reader = reader;
    this.#limits = limits;
    this.#hooks = hooks;
    this.#left = 4 * source.size + 2 ** 20;
  }

  async read({ headers, ends }: ZipMarks): Promise<void> {
    await this.#everyEntry(headers);
    await this.#everyTable(ends);
    // Le hasard n'excuse un en-tête illisible que s'il est seul : parti d'une vraie entrée, 7-Zip suit les autres sans
    // regarder d'aussi près, ou y remonte par la table ; `unzip` ne suit qu'elle.
    if (this.#chance && this.#entry) throw new NotReadError();
  }

  async #everyEntry(places: readonly number[]): Promise<void> {
    this.#places = new Set(places);
    let next = 0;
    while (next < places.length) next = await this.#run(places, next);
  }

  /** Entrées qui se suivent, d'une seule lecture. Rend le rang de la première qui n'en est pas. */
  async #run(places: readonly number[], first: number): Promise<number> {
    const start = places[first] ?? 0;
    const names = createEntryNames();
    const whole: ReadEntry[] = [];
    let index = first;
    const bytes = new Bytes(this.#from(start));
    const failure = await (async () => {
      try {
        for (let at = places[index]; at === start + bytes.position; at = places[index]) {
          await bytes.exactly(LOCAL_MARK.length);
          const entry = await this.#reader.entryAlone(bytes, names.see);
          this.#entries.set(at, entry);
          this.#entry ||= !entry.byChance;
          whole.push({ ...entry, data: start + entry.data });
          index += 1;
        }
        return null;
      } catch (error) {
        if (!(error instanceof NotReadError)) throw error;
        return error;
      } finally {
        await bytes.close();
        this.#spend(bytes.position);
      }
    })();
    if (names.found()) this.#hooks.onMacros?.();
    for (const entry of whole) await this.#wholeEntry(entry);
    if (failure === null) return index;
    await this.#brokenEntry(places[index] ?? 0, failure);
    return index + 1;
  }

  #spend(bytes: number): void {
    this.#left -= bytes;
    if (this.#left < 0) throw new NotReadError();
  }

  /**
   * Une entrée entière. L'antivirus en lit certaines de lui-même, mais pas derrière tout contenu, ni quand les tailles
   * viennent après les données : elles lui sont toutes données.
   */
  async #wholeEntry({ method, packed, size, crc, data, late }: ReadEntry): Promise<void> {
    // Des tailles fausses dans l'en-tête : des logiciels les croiraient, et s'arrêteraient ailleurs.
    if (late !== null && (![0, packed].includes(late.packed) || ![0, size].includes(late.size))) {
      throw new NotReadError();
    }
    if (size === 0) return;
    this.#spend(packed);
    const fragment: Fragment = {
      size,
      open: async () => {
        const part =
          packed > BLOCK_BYTES
            ? ranged(this.#source, data, data + packed - 1)
            : inMemory(await this.#read(data, packed));
        return unchanged(method === STORE ? part : inflatedPart(part), crc);
      },
    };
    await give(fragment, this.#hooks);
  }

  async #read(start: number, length: number): Promise<Buffer> {
    if (length > BLOCK_BYTES) return readRange(this.#source, start, length);
    const { from, bytes } = this.#block;
    if (start < from || start + length > from + bytes.length) {
      const most = Math.min(BLOCK_BYTES, this.#source.size - start);
      this.#block = { from: start, bytes: await readRange(this.#source, start, most) };
    }
    const at = start - this.#block.from;
    return this.#block.bytes.subarray(at, at + length);
  }

  /** Le document à partir de `start` : ce qui est déjà en mémoire, puis la suite si elle est demandée. */
  async *#from(start: number): AsyncGenerator<Uint8Array> {
    await this.#read(start, 1);
    const { from, bytes } = this.#block;
    yield bytes.subarray(start - from);
    const next = from + bytes.length;
    if (next < this.#source.size) yield* ranged(this.#source, next, this.#source.size - 1);
  }

  /** Une entrée coupée ou mensongère : ce qu'un logiciel en tirerait malgré tout, ou un refus. */
  async #brokenEntry(at: number, failure: NotReadError): Promise<void> {
    this.#broken += 1;
    if (this.#broken > MAX_BROKEN_ENTRIES) throw new NotReadError();
    const header = await readHeader(
      this.#source.size,
      (start, length) => this.#read(start, length),
      at,
    );
    if (header === null) return;
    if (header.byChance) {
      this.#chance = true;
      return;
    }
    this.#entry = true;
    // Une méthode qui n'existe pas : un en-tête coupé de sa suite, dont personne ne tire rien.
    if (!isKnownMethod(header.method)) return;
    if ((header.flags & ENCRYPTED) !== 0) throw new NotReadError('encrypted');
    if ((header.flags & ~KNOWN_FLAGS) !== 0) throw new NotReadError();
    if (header.method !== STORE && header.method !== DEFLATE) throw new NotReadError();
    // Sans taille annoncée, chaque logiciel l'arrêterait à un endroit différent.
    if ((header.flags & LATE_SIZES) !== 0) throw failure;
    const most = Math.min(MAX_BROKEN_BYTES, this.#limits.maxEntryBytes - 1);
    if (header.packed > most) throw new NotReadError();
    const length = Math.min(this.#source.size - header.data, header.packed);
    const input = await this.#read(header.data, length);
    const readings = header.method === STORE ? [input] : inflateWhatCan(input, most);
    if (readings === null) throw new NotReadError();
    // 7-Zip s'arrête à la taille annoncée, même quand les données continuent.
    const { method, crc, packed, size } = header;
    const [longest] = readings;
    if (longest !== undefined && size > 0 && !readings.some((bytes) => bytes.length === size)) {
      if (size < longest.length) readings.push(longest.subarray(0, size));
    }
    this.#broken += readings.length - 1;
    this.#brokenBytes += readings.reduce((sum, bytes) => sum + bytes.length, input.length);
    if (this.#brokenBytes > MAX_BROKEN_TOTAL) throw new NotReadError();
    // Rien de plus : un nom peut occuper 128 Kio.
    this.#entries.set(at, { method, crc, packed, size });
    for (const bytes of readings) {
      const macros = createMacroFinder(header.name);
      macros.push(bytes);
      if (macros.found()) this.#hooks.onMacros?.();
      await this.#reader.content(inMemory(bytes), 1);
      await give({ size: bytes.length, open: () => Promise.resolve(inMemory(bytes)) }, this.#hooks);
    }
  }

  /**
   * Les tables, où qu'elles soient : arrivé au bout des entrées qu'il a trouvées, 7-Zip suit la table qui vient derrière,
   * et remonte par elle à celles qu'il n'avait pas vues.
   */
  async #everyTable(places: readonly number[]): Promise<void> {
    if (places.length > MAX_TABLES) throw new NotReadError();
    /** Lues une seule fois ; mais chaque fin compte les positions à sa façon. */
    const tables = new Map<number, TableLine[]>();
    for (const at of places) {
      // Avec ce qui précède : le repère d'une fin en zip64.
      const from = Math.max(0, at - LOCATOR64_BYTES);
      const length = Math.min(this.#source.size, at + END_BYTES) - from;
      const end = archiveEnd(await this.#read(from, length), at - from, from);
      if (end === null) continue;
      // Selon les logiciels, les positions partent du début supposé de l'archive ou de celui du fichier.
      for (const table of [end.table, end.table - end.start]) {
        const last = this.#source.size - CENTRAL_BYTES;
        if (table < 0 || table > last) continue;
        const lines = tables.get(table) ?? (await this.#table(table));
        tables.set(table, lines);
        this.#follow(lines, end.start);
      }
    }
  }

  /** Les lignes de la table qui commence à `from`. */
  async #table(from: number): Promise<TableLine[]> {
    const lines: TableLine[] = [];
    await withBytes(this.#source, [from, this.#source.size - 1], async (bytes) => {
      // La table s'arrête où sa suite manque : aucun logiciel ne la reprend plus loin.
      while ((await bytes.upTo(4)).equals(CENTRAL_MARK)) {
        lines.push(await readTableLine(bytes));
        this.#lines += 1;
        if (this.#lines > MAX_PLACES) throw new NotReadError();
      }
    });
    return lines;
  }

  /** Chaque ligne mène à un en-tête qu'elle décrit, donc à une entrée relue plus haut, ou à rien. */
  #follow(lines: readonly TableLine[], start: number): void {
    this.#entry ||= lines.length > 0;
    for (const line of lines) {
      const places = [start + line.at, line.at];
      // Hors du contenu, `unzip` relit ce qu'il avait en mémoire, et peut y trouver une entrée.
      if (places.every((at) => at < 0 || at >= this.#source.size)) throw new NotReadError();
      for (const at of places) {
        if (this.#places.has(at)) matchLine(line, this.#entries.get(at));
      }
    }
  }
}

async function* inMemory(bytes: Buffer): AsyncGenerator<Buffer> {
  await Promise.resolve();
  for (let at = 0; at < bytes.length; at += 65_536) yield bytes.subarray(at, at + 65_536);
}

/** Le stockage rend une seconde fois ce qui a été vérifié ; sinon l'antivirus lirait autre chose. */
async function* unchanged(
  source: AsyncIterable<Uint8Array>,
  crc: number,
): AsyncGenerator<Uint8Array> {
  let read = 0;
  for await (const part of source) {
    read = crc32(part, read);
    yield part;
  }
  if (read !== crc) throw new Error('contenu changé entre deux lectures');
}

/** Les données compressées d'une entrée, décompressées. */
async function* inflatedPart(source: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  const bytes = new Bytes(source);
  try {
    yield* inflated(bytes);
  } finally {
    await bytes.close();
  }
}

/**
 * Relit un contenu. Null : rien n'a échappé (ou il ne porte pas de ZIP), sous réserve de ce que `onFragment` a dit.
 * Sinon, la raison pour laquelle « sain » ne peut pas se dire. Une panne de la source ou d'un crochet est levée telle
 * quelle.
 */
export async function readAgain(
  source: Readable,
  limits: ReadThroughLimits,
  hooks: ReadAgainHooks = {},
): Promise<ScanReason | null> {
  if (source.size === 0) return null;
  const newReader = (zipsElsewhere = false) =>
    new Reader(limits, () => hooks.onMacros?.(), zipsElsewhere);
  const whole = () => source.open({ start: 0, end: source.size - 1 });
  const giveApart = async (reader: Reader): Promise<void> => {
    const bytes = reader.apart();
    await give({ size: bytes.length, open: () => Promise.resolve(inMemory(bytes)) }, hooks);
  };
  try {
    const taken = takenFor(source.head);
    if (taken === 'other') throw new NotReadError();
    const reader = newReader();
    if (looksLikeArchive(source.head)) {
      await reader.content(await whole(), 0);
      await giveApart(reader);
      return null;
    }
    if (source.marks === null) throw new NotReadError();
    if (taken === 'tar') {
      const tar = newReader(true);
      await tar.content(await whole(), 0);
      await giveApart(tar);
    }
    await new RawContent(source, reader, limits, hooks).read(source.marks);
    // Un tar compressé dans une archive accrochée là.
    await giveApart(reader);
    return null;
  } catch (error) {
    if (error instanceof StoppedError) return null;
    if (error instanceof NotReadError) return error.reason;
    throw error;
  }
}
