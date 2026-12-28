// Seconde lecture d'un contenu que l'antivirus a déclaré sain (D-122). ClamAV saute sans le dire les parties d'un ZIP
// qu'il ne sait pas lire (`docs/notes/clamav-pdfjs-1.3.md`, F4). Plutôt que de chercher ces cas un à un, on n'admet
// qu'une archive lue du premier au dernier octet, où tout concorde, archives imbriquées comprises. Word, Excel et
// PowerPoint sont des ZIP. Lecture en flux : la mémoire ne dépend pas de la taille.
import { crc32, createInflateRaw } from 'node:zlib';
import { createEntryNames, createMacroFinder } from '../domain/macros.ts';
import type { ScanReason } from '../domain/scan.ts';
import { inflateWhatCan } from './partial-inflate.ts';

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
/** Signatures de fin d'archive relues dans un même contenu. */
const MAX_ENDS = 64;
/** En-têtes d'entrée relus dans un ancien document Office, et lignes de ses tables. */
const MAX_PLACES = 4096;
/** Ce qui est gardé en mémoire pour être analysé à part. */
const MAX_FRAGMENT_BYTES = 32 * 2 ** 20;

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
 * Contenus derrière lesquels l'antivirus trouve une archive : programme Windows, document OLE, PDF. Il ne la cherche
 * pas derrière tous (gzip, tar, MP3), sans le dire : seuls ceux éprouvés sont admis.
 */
function carriesArchives(head: Uint8Array): boolean {
  const starts = Buffer.from(head).toString('latin1');
  return starts.startsWith('MZ') || starts.startsWith('%PDF-') || startsAsOle(head);
}

/** Ancien document Office. */
function startsAsOle(head: Uint8Array): boolean {
  return Buffer.from(head)
    .toString('latin1')
    .startsWith('\u00d0\u00cf\u0011\u00e0\u00a1\u00b1\u001a\u00e1');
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
  /** Juste après le commentaire. */
  end: number;
  /** Des entrées ou une table la rendent plausible, sans regarder à la place annoncée. */
  plausible: boolean;
}

/** Les fins d'archive d'un contenu qui n'est pas un ZIP. `tail` : ses derniers octets, à partir de `from`. */
function archiveEnds(tail: Buffer, from: number): ArchiveEnd[] {
  const ends: ArchiveEnd[] = [];
  const firstLine = tail.indexOf(CENTRAL_MARK);
  for (let at = tail.indexOf(END_MARK); at >= 0; at = tail.indexOf(END_MARK, at + 1)) {
    if (at + END_BYTES > tail.length) break;
    // Fin en zip64 : l'antivirus et les logiciels ne la cherchent pas au même endroit.
    if (at >= 20 && tail.readUInt32LE(at - 20) === LOCATOR64) throw new NotReadError();
    const count = tail.readUInt16LE(at + 10);
    const table = from + at - tail.readUInt32LE(at + 12);
    ends.push({
      table,
      start: table - tail.readUInt32LE(at + 16),
      end: from + at + END_BYTES + tail.readUInt16LE(at + 20),
      plausible:
        (firstLine >= 0 && firstLine < at) ||
        (tail.readUInt32LE(at + 4) === 0 && count > 0 && tail.readUInt16LE(at + 8) === count),
    });
    if (ends.length > MAX_ENDS) throw new NotReadError();
  }
  return ends;
}

/** Octets lus dans l'ordre, avec retour en arrière sur le dernier morceau. */
class Bytes {
  readonly #source: AsyncIterator<Uint8Array>;
  #held: Buffer = Buffer.alloc(0);
  /** Octets déjà rendus. */
  position = 0;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.#source = source[Symbol.asyncIterator]();
  }

  /** Morceau suivant, de `max` octets au plus ; null à la fin. */
  async some(max = Infinity): Promise<Buffer | null> {
    while (this.#held.length === 0) {
      const next = await this.#source.next();
      if (next.done === true) return null;
      const { value } = next;
      this.#held = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    }
    const bytes = this.#held.subarray(0, max);
    this.#held = this.#held.subarray(bytes.length);
    this.position += bytes.length;
    return bytes;
  }

  /** Remet des octets à lire. */
  back(bytes: Buffer): void {
    if (bytes.length === 0) return;
    this.#held = this.#held.length === 0 ? bytes : Buffer.concat([bytes, this.#held]);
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
      const part = await bytes.some();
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

/** Champs d'une extension ZIP, ou null s'ils débordent. */
function zip64Field(extra: Buffer): Buffer | null {
  for (let at = 0; at + 4 <= extra.length;) {
    const length = extra.readUInt16LE(at + 2);
    if (extra.readUInt16LE(at) === ZIP64_FIELD) return extra.subarray(at + 4, at + 4 + length);
    at += 4 + length;
  }
  return null;
}

class Reader {
  readonly #limits: ReadThroughLimits;
  #total = 0;
  #entries = 0;
  readonly #onMacros: () => void;

  constructor(limits: ReadThroughLimits, onMacros: () => void) {
    this.#limits = limits;
    this.#onMacros = onMacros;
  }

  /** Lit un contenu jusqu'au bout ; lève NotReadError si c'est un ZIP qui ne se lit pas en entier. */
  async content(source: AsyncIterable<Uint8Array>, depth: number): Promise<void> {
    const bytes = new Bytes(source);
    try {
      const start = await bytes.upTo(4);
      bytes.back(start);
      if (looksLikeArchive(start)) {
        if (depth > MAX_NESTING) throw new NotReadError();
        await this.archive(bytes, depth);
      } else await this.#other(bytes);
    } finally {
      await bytes.close();
    }
  }

  /** Autre contenu, dans une archive : un ZIP accroché à sa fin ne peut pas être relu, il faudrait revenir en arrière. */
  async #other(bytes: Bytes): Promise<void> {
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
    const hung = archiveEnds(tail, from).some(({ table, plausible }) => {
      if (plausible) return true;
      if (table < 0) return false;
      return table < from || tail.indexOf(CENTRAL_MARK, table - from) === table - from;
    });
    if (hung) throw new NotReadError();
  }

  /**
   * Une archive, de son premier octet à son dernier : rien avant, rien après, rien entre. `hung` : accrochée derrière
   * un autre contenu, où l'antivirus ne lit que les entrées dont l'en-tête donne la taille.
   */
  async archive(bytes: Bytes, depth: number, hung = false): Promise<void> {
    const found = new Map<number, Entry>();
    const names = createEntryNames();
    let signature: number;
    for (;;) {
      const at = bytes.position;
      signature = (await bytes.exactly(4)).readUInt32LE(0);
      if (signature !== LOCAL) break;
      this.#entries += 1;
      if (this.#entries > MAX_ENTRIES) throw new NotReadError();
      found.set(at, await this.#entry(bytes, depth, hung, names.see));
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

  /** Une entrée hors de toute archive, après sa signature : lue comme si elle en était une. */
  async entryAlone(bytes: Bytes, see: (name: string) => void): Promise<void> {
    this.#entries += 1;
    if (this.#entries > MAX_ENTRIES) throw new NotReadError();
    await this.#entry(bytes, 0, true, see);
  }

  /** Une entrée, après sa signature : en-tête, contenu relu et vérifié, descripteur. */
  async #entry(
    bytes: Bytes,
    depth: number,
    hung: boolean,
    see: (name: string) => void,
  ): Promise<Entry> {
    const head = await bytes.exactly(LOCAL_BYTES - 4);
    const flags = head.readUInt16LE(2);
    const method = head.readUInt16LE(4);
    const names = await bytes.exactly(head.readUInt16LE(22) + head.readUInt16LE(24));
    const extra = names.subarray(head.readUInt16LE(22));
    const name = names.toString('utf8', 0, head.readUInt16LE(22));
    see(name);
    const macros = createMacroFinder(name);
    if ((flags & ENCRYPTED) !== 0) throw new NotReadError('encrypted');
    if ((flags & ~KNOWN_FLAGS) !== 0) throw new NotReadError();
    if (method !== STORE && method !== DEFLATE) throw new NotReadError();
    const late = (flags & LATE_SIZES) !== 0;
    if (late && hung) throw new NotReadError();
    const packed = head.readUInt32LE(14);
    const size = head.readUInt32LE(18);
    // Tailles renvoyées à l'extension zip64 : l'antivirus saute l'entrée, sauf si un descripteur les redit.
    if (!late && (packed === IN_ZIP64 || size === IN_ZIP64)) throw new NotReadError();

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
    return real;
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
  /** Ses premiers octets (huit suffisent). */
  head: Uint8Array;
  size: number;
  /** Ses octets de `start` à `end` compris. */
  open(range: { start: number; end: number }): Promise<AsyncIterable<Uint8Array>>;
}

async function readRange(source: Readable, start: number, length: number): Promise<Buffer> {
  const bytes = new Bytes(await source.open({ start, end: start + length - 1 }));
  try {
    const read = await bytes.upTo(length);
    // Un contenu plus court qu'annoncé est une panne, pas un verdict.
    if (read.length !== length) throw new Error('contenu rendu incomplet');
    return read;
  } finally {
    await bytes.close();
  }
}

const LOCAL_MARK = signed(LOCAL);

async function isAt(source: Readable, at: number, mark: Buffer): Promise<boolean> {
  if (at < 0 || at + mark.length > source.size) return false;
  return (await readRange(source, at, mark.length)).equals(mark);
}

async function withBytes<T>(
  source: Readable,
  [start, end]: [number, number],
  read: (bytes: Bytes) => Promise<T>,
): Promise<T> {
  const bytes = new Bytes(await source.open({ start, end }));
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
  /** Premier octet de ses données. */
  data: number;
}

async function readHeader(source: Readable, at: number): Promise<Announced | null> {
  if (at + LOCAL_BYTES > source.size) return null;
  const head = await readRange(source, at, LOCAL_BYTES);
  const nameBytes = head.readUInt16LE(26);
  const data = at + LOCAL_BYTES + nameBytes + head.readUInt16LE(28);
  if (data > source.size) return null;
  return {
    flags: head.readUInt16LE(6),
    method: head.readUInt16LE(8),
    crc: head.readUInt32LE(14),
    packed: head.readUInt32LE(18),
    size: head.readUInt32LE(22),
    name: (await readRange(source, at + LOCAL_BYTES, nameBytes)).toString('utf8'),
    data,
  };
}

/** Places de tous les en-têtes d'entrée d'un contenu. */
async function findHeaders(source: Readable): Promise<number[]> {
  const places: number[] = [];
  await withBytes(source, [0, source.size - 1], async (bytes) => {
    let held: Buffer = Buffer.alloc(0);
    let from = 0;
    for (let part = await bytes.some(); part !== null; part = await bytes.some()) {
      held = Buffer.concat([held, part]);
      for (let i = held.indexOf(LOCAL_MARK); i >= 0; i = held.indexOf(LOCAL_MARK, i + 1)) {
        places.push(from + i);
        if (places.length > MAX_PLACES) throw new NotReadError();
      }
      const passed = Math.max(0, held.length - LOCAL_MARK.length + 1);
      from += passed;
      held = held.subarray(passed);
    }
  });
  return places;
}

/** Ce que la seconde lecture signale au passage. */
export interface ReadAgainHooks {
  /** Une archive porte des macros (D-125) ; le contenu lui-même, hors archive, n'est pas regardé. */
  onMacros?: () => void;
  /**
   * Un morceau qu'un logiciel saurait extraire et que l'antivirus n'a pas lu (D-126) : à lui faire lire à part avant de
   * dire le contenu sain. Sans ce crochet, un contenu qui en porte est refusé.
   */
  onFragment?: (bytes: Buffer) => void;
}

/**
 * Ancien document Office (D-126). Il range ses contenus par secteurs, dans le désordre : les archives qu'il porte
 * peuvent être morcelées dans le fichier, sans que rien n'aille de travers. L'antivirus reconstitue le document, et lit
 * aussi, dans le fichier brut, toute entrée entière d'après son propre en-tête. Mais un logiciel de décompression ouvre
 * aussi le fichier brut, en suivant une table (`unzip`) ou les en-têtes un à un (7-Zip) : chaque en-tête est donc relu
 * ici, et ce que l'antivirus aurait sauté (entrée coupée, tailles tardives) lui est donné à part.
 */
class OldDocument {
  readonly #source: Readable;
  readonly #reader: Reader;
  readonly #limits: ReadThroughLimits;
  readonly #hooks: ReadAgainHooks;
  readonly #depth: number;
  #kept = 0;
  #lines = 0;

  constructor(
    source: Readable,
    reader: Reader,
    limits: ReadThroughLimits,
    hooks: ReadAgainHooks,
    depth: number,
  ) {
    this.#source = source;
    this.#reader = reader;
    this.#limits = limits;
    this.#hooks = hooks;
    this.#depth = depth;
  }

  async entries(): Promise<void> {
    const places = await findHeaders(this.#source);
    let next = 0;
    while (next < places.length) next = await this.#run(places, next);
  }

  /** Entrées qui se suivent, d'une seule lecture. Rend le rang de la première qui n'en est pas. */
  async #run(places: readonly number[], first: number): Promise<number> {
    const start = places[first] ?? 0;
    const names = createEntryNames();
    let index = first;
    const unread = await withBytes(this.#source, [start, this.#source.size - 1], async (bytes) => {
      while (places[index] === start + bytes.position) {
        try {
          await bytes.exactly(LOCAL_MARK.length);
          await this.#reader.entryAlone(bytes, names.see);
        } catch (error) {
          if (!(error instanceof NotReadError)) throw error;
          return true;
        }
        index += 1;
      }
      return false;
    });
    if (names.found()) this.#hooks.onMacros?.();
    if (!unread) return index;
    await this.#fragment(places[index] ?? 0);
    return index + 1;
  }

  /** Donne à analyser ce qu'un logiciel tirerait d'une entrée que l'antivirus ne lit pas, ou refuse le contenu. */
  async #fragment(at: number): Promise<void> {
    const header = await readHeader(this.#source, at);
    // Une méthode qui n'existe pas : un en-tête coupé de sa suite, dont personne ne tire rien.
    if (header === null || !isKnownMethod(header.method)) return;
    if ((header.flags & ENCRYPTED) !== 0) throw new NotReadError('encrypted');
    if ((header.flags & ~KNOWN_FLAGS) !== 0) throw new NotReadError();
    const left = this.#source.size - header.data;
    const most = Math.min(MAX_FRAGMENT_BYTES, this.#limits.maxEntryBytes - 1);
    let bytes: Buffer | null;
    if (header.method === DEFLATE) {
      const input = await readRange(this.#source, header.data, Math.min(left, MAX_FRAGMENT_BYTES));
      bytes = inflateWhatCan(input, most);
    } else if (header.method === STORE && (header.flags & LATE_SIZES) === 0) {
      if (header.packed > most) throw new NotReadError();
      bytes = await readRange(this.#source, header.data, Math.min(left, header.packed));
    } else throw new NotReadError();
    if (bytes === null) throw new NotReadError();
    if (bytes.length === 0) return;
    this.#kept += bytes.length;
    if (this.#kept > MAX_FRAGMENT_BYTES || this.#hooks.onFragment === undefined) {
      throw new NotReadError();
    }
    const macros = createMacroFinder(header.name);
    macros.push(bytes);
    if (macros.found()) this.#hooks.onMacros?.();
    await readContent(inMemory(bytes), this.#limits, this.#hooks, this.#depth + 1);
    this.#hooks.onFragment(bytes);
  }

  /**
   * La table d'une archive : chaque ligne mène à un en-tête qu'elle décrit, donc à une entrée relue plus haut, ou à rien.
   */
  async table({ table, start }: ArchiveEnd): Promise<void> {
    // Selon les logiciels, les positions partent du début supposé de l'archive ou de celui du fichier.
    for (const from of new Set([table, table - start])) {
      if (!(await isAt(this.#source, from, CENTRAL_MARK))) continue;
      const lines: TableLine[] = [];
      await withBytes(this.#source, [from, this.#source.size - 1], async (bytes) => {
        // La table s'arrête où sa suite manque : aucun logiciel ne la reprend plus loin.
        while ((await bytes.upTo(4)).equals(CENTRAL_MARK)) {
          lines.push(await readTableLine(bytes));
          this.#lines += 1;
          if (this.#lines > MAX_PLACES) throw new NotReadError();
        }
      });
      for (const line of lines) {
        for (const at of new Set([start + line.at, line.at])) await this.#line(line, at);
      }
    }
  }

  async #line(line: TableLine, at: number): Promise<void> {
    if (!(await isAt(this.#source, at, LOCAL_MARK))) return;
    const header = await readHeader(this.#source, at);
    if (header === null) return;
    // Tailles tardives : l'en-tête ne dit que la méthode, et l'entrée a été décompressée jusqu'au bout.
    const late = (header.flags & LATE_SIZES) !== 0 && header.method === DEFLATE;
    matchLine(line, late ? { ...line, method: header.method } : header);
  }
}

/** Relit les archives accrochées à la fin d'un contenu qui n'en est pas une. */
async function readHung(
  source: Readable,
  reader: Reader,
  document: OldDocument | null,
): Promise<void> {
  const from = Math.max(0, source.size - TAIL_BYTES);
  const tail = await readRange(source, from, source.size - from);
  for (const found of archiveEnds(tail, from)) {
    if (document !== null) {
      await document.table(found);
      continue;
    }
    const { table, start, end, plausible } = found;
    const there = await isAt(source, table, CENTRAL_MARK);
    if (!there && !plausible) continue;
    // `start` nul : positions comptées depuis le début du contenu, qui n'est pas celui de l'archive.
    if (!there || !carriesArchives(source.head) || start <= 0 || end > source.size)
      throw new NotReadError();
    await withBytes(source, [start, end - 1], (bytes) => reader.archive(bytes, 0, true));
  }
}

function inMemory(bytes: Buffer): Readable {
  return {
    head: bytes.subarray(0, 8),
    size: bytes.length,
    open: ({ start, end }) =>
      Promise.resolve(
        (async function* () {
          await Promise.resolve();
          yield bytes.subarray(start, end + 1);
        })(),
      ),
  };
}

/** Lève NotReadError si tout n'a pas pu être lu. */
async function readContent(
  source: Readable,
  limits: ReadThroughLimits,
  hooks: ReadAgainHooks,
  depth: number,
): Promise<void> {
  if (source.size === 0) return;
  if (depth > MAX_NESTING) throw new NotReadError();
  const reader = new Reader(limits, () => hooks.onMacros?.());
  if (looksLikeArchive(source.head)) {
    await reader.content(await source.open({ start: 0, end: source.size - 1 }), 0);
    return;
  }
  const document = startsAsOle(source.head)
    ? new OldDocument(source, reader, limits, hooks, depth)
    : null;
  await document?.entries();
  await readHung(source, reader, document);
}

/**
 * Relit un contenu. Null : rien n'a échappé (ou il ne porte pas de ZIP), sous réserve de ce qui est donné à
 * `onFragment`. Sinon, la raison pour laquelle « sain » ne peut pas se dire. Une panne de la source est levée telle
 * quelle.
 */
export async function readAgain(
  source: Readable,
  limits: ReadThroughLimits,
  hooks: ReadAgainHooks = {},
): Promise<ScanReason | null> {
  try {
    await readContent(source, limits, hooks, 0);
    return null;
  } catch (error) {
    if (error instanceof NotReadError) return error.reason;
    throw error;
  }
}
