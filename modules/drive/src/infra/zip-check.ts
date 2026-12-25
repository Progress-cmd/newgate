// Seconde lecture d'un contenu que l'antivirus a déclaré sain (D-122). ClamAV saute sans le dire les parties d'un ZIP
// qu'il ne sait pas lire (`docs/notes/clamav-pdfjs-1.3.md`, F4). Plutôt que de chercher ces cas un à un, on n'admet
// qu'une archive lue du premier au dernier octet, où tout concorde, archives imbriquées comprises. Word, Excel et
// PowerPoint sont des ZIP. Lecture en flux : la mémoire ne dépend pas de la taille.
import { crc32, createInflateRaw } from 'node:zlib';
import type { ScanReason } from '../domain/scan.ts';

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
export function looksLikeArchive(head: Uint8Array): boolean {
  if (head.length < 4) return false;
  const signature = Buffer.from(head.buffer, head.byteOffset, 4).readUInt32LE(0);
  return [LOCAL, CENTRAL, DESCRIPTOR, END, END64].includes(signature);
}

/** Fin d'un contenu où peut se trouver la fin d'une archive : son dernier bloc et le plus long commentaire. */
export const TAIL_BYTES = END_BYTES + 0xffff;

/**
 * Vrai si une archive est accrochée à la fin d'un autre contenu : des logiciels l'ouvrent quand même. Un programme
 * Windows (`MZ`, installateur) n'est pas concerné : l'antivirus juge le programme.
 */
export function archiveAtEnd(head: Uint8Array, tail: Buffer): boolean {
  if (head[0] === 0x4d && head[1] === 0x5a) return false;
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  for (let at = tail.indexOf(signature); at >= 0; at = tail.indexOf(signature, at + 1)) {
    if (at + END_BYTES > tail.length) return false;
    if (at + END_BYTES + tail.readUInt16LE(at + 20) === tail.length) return true;
  }
  return false;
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

/** Remplace, dans l'ordre, les valeurs renvoyées à l'extension zip64. */
function widened(values: readonly number[], extra: Buffer): number[] {
  const field = zip64Field(extra);
  let at = 0;
  return values.map((value) => {
    if (value !== IN_ZIP64) return value;
    if (field === null || at + 8 > field.length) throw new NotReadError();
    const wide = field.readBigUInt64LE(at);
    at += 8;
    if (wide > BigInt(Number.MAX_SAFE_INTEGER)) throw new NotReadError();
    return Number(wide);
  });
}

class Reader {
  readonly #limits: ReadThroughLimits;
  #total = 0;
  #entries = 0;

  constructor(limits: ReadThroughLimits) {
    this.#limits = limits;
  }

  /** Lit un contenu jusqu'au bout ; lève NotReadError si c'est un ZIP qui ne se lit pas en entier. */
  async content(source: AsyncIterable<Uint8Array>, depth: number): Promise<void> {
    const bytes = new Bytes(source);
    try {
      const start = await bytes.upTo(4);
      bytes.back(start);
      if (looksLikeArchive(start)) {
        if (depth > MAX_NESTING) throw new NotReadError();
        await this.#archive(bytes, depth);
      } else await this.#other(bytes);
    } finally {
      await bytes.close();
    }
  }

  /** Autre contenu : seul un ZIP accroché à sa fin compte. */
  async #other(bytes: Bytes): Promise<void> {
    const head = await bytes.upTo(2);
    let tail: Buffer = head;
    for (let part = await bytes.some(); part !== null; part = await bytes.some()) {
      tail = Buffer.concat([tail, part]);
      if (tail.length > 4 * TAIL_BYTES) tail = tail.subarray(-TAIL_BYTES);
    }
    if (archiveAtEnd(head, tail)) throw new NotReadError();
  }

  async #archive(bytes: Bytes, depth: number): Promise<void> {
    const found = new Map<number, Entry>();
    let signature: number;
    for (;;) {
      const at = bytes.position;
      signature = (await bytes.exactly(4)).readUInt32LE(0);
      if (signature !== LOCAL) break;
      this.#entries += 1;
      if (this.#entries > MAX_ENTRIES) throw new NotReadError();
      found.set(at, await this.#entry(bytes, depth));
    }
    const count = found.size;
    const tableAt = bytes.position - 4;
    for (; signature === CENTRAL; signature = (await bytes.exactly(4)).readUInt32LE(0)) {
      await matchTableLine(bytes, found);
    }
    // Une entrée absente de la table ne serait vue que de certains logiciels.
    if (found.size > 0) throw new NotReadError();
    const extended = signature === END64;
    if (extended) {
      const length = Number((await bytes.exactly(8)).readBigUInt64LE(0));
      if (length > 1024) throw new NotReadError();
      await bytes.exactly(length);
      if ((await bytes.exactly(4)).readUInt32LE(0) !== LOCATOR64) throw new NotReadError();
      await bytes.exactly(16);
      signature = (await bytes.exactly(4)).readUInt32LE(0);
    }
    if (signature !== END) throw new NotReadError();
    const end = await bytes.exactly(END_BYTES - 4);
    const told = end.readUInt16LE(6);
    const place = end.readUInt32LE(12);
    // Une valeur ne peut se renvoyer à l'extension que si elle est là.
    if (told !== count && !(extended && told === 0xffff)) throw new NotReadError();
    if (place !== tableAt && !(extended && place === IN_ZIP64)) throw new NotReadError();
    await bytes.exactly(end.readUInt16LE(16));
    if ((await bytes.some()) !== null) throw new NotReadError();
  }

  /** Une entrée, après sa signature : en-tête, contenu relu et vérifié, descripteur. */
  async #entry(bytes: Bytes, depth: number): Promise<Entry> {
    const head = await bytes.exactly(LOCAL_BYTES - 4);
    const flags = head.readUInt16LE(2);
    const method = head.readUInt16LE(4);
    const names = await bytes.exactly(head.readUInt16LE(22) + head.readUInt16LE(24));
    const extra = names.subarray(head.readUInt16LE(22));
    if ((flags & ENCRYPTED) !== 0) throw new NotReadError('encrypted');
    if ((flags & ~KNOWN_FLAGS) !== 0) throw new NotReadError();
    if (method !== STORE && method !== DEFLATE) throw new NotReadError();
    const late = (flags & LATE_SIZES) !== 0;
    const packed = head.readUInt32LE(14);
    const size = head.readUInt32LE(18);
    // Tailles renvoyées à l'extension zip64 : l'antivirus saute l'entrée, sauf si un descripteur les redit.
    if (!late && (packed === IN_ZIP64 || size === IN_ZIP64)) throw new NotReadError();

    const start = bytes.position;
    const data = method === STORE ? stored(bytes, packed) : inflated(bytes);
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
        yield part;
      }
    };
    await this.content(checked.call(this), depth + 1);
    const real = { method, packed: bytes.position - start, size: read, crc };

    let told = { packed, size, crc: head.readUInt32LE(10) };
    if (late) {
      // Signature facultative, empreinte, puis les deux tailles sur 32 ou 64 bits.
      const wide = zip64Field(extra) !== null;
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

/** Une ligne de la table, après sa signature : elle décrit une entrée lue, exactement, et une seule fois. */
async function matchTableLine(bytes: Bytes, found: Map<number, Entry>): Promise<void> {
  const line = await bytes.exactly(CENTRAL_BYTES - 4);
  const [nameLength, extraLength, commentLength] = [24, 26, 28].map((at) => line.readUInt16LE(at));
  const rest = await bytes.exactly((nameLength ?? 0) + (extraLength ?? 0) + (commentLength ?? 0));
  const extra = rest.subarray(nameLength, (nameLength ?? 0) + (extraLength ?? 0));
  const [size, packed, at = -1] = widened(
    [line.readUInt32LE(20), line.readUInt32LE(16), line.readUInt32LE(38)],
    extra,
  );
  const entry = found.get(at);
  if (
    entry?.method !== line.readUInt16LE(6) ||
    entry.crc !== line.readUInt32LE(12) ||
    entry.packed !== packed ||
    entry.size !== size ||
    (line.readUInt16LE(4) & ~KNOWN_FLAGS) !== 0
  ) {
    throw new NotReadError();
  }
  found.delete(at);
}

/**
 * Lit tout le contenu. Null : rien n'a échappé (ou ce n'est pas un ZIP). Sinon, la raison pour laquelle « sain » ne
 * peut pas se dire. Une panne de la source est levée telle quelle.
 */
export async function readThrough(
  source: AsyncIterable<Uint8Array>,
  limits: ReadThroughLimits,
): Promise<ScanReason | null> {
  try {
    await new Reader(limits).content(source, 0);
    return null;
  } catch (error) {
    if (error instanceof NotReadError) return error.reason;
    throw error;
  }
}
