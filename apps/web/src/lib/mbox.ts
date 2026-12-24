// Lecture d'un fichier `.mbox` dans le navigateur (D-106) : Google Takeout, Thunderbird et d'autres. Le fichier
// peut peser plusieurs Gio et vient de n'importe qui : il est lu en flux, et rien n'y est sans borne.

export interface MboxEntry {
  /** Message sans sa ligne d'enveloppe, fins de ligne en CRLF ; coupé à `maxBytes`. */
  raw: Uint8Array<ArrayBuffer>;
  /** Ligne `From …` qui le précède dans le fichier. */
  envelope: string;
  /** Faux : plus gros que `maxBytes`, seul le début est gardé. */
  complete: boolean;
  /** Taille entière, en octets. */
  size: number;
  /** Position dans le fichier où commence la suite. */
  end: number;
}

const LF = 10;
const CR = 13;
const GT = 62;
const FROM = [70, 114, 111, 109, 32]; // « From »
/** Morceau de ligne au plus : une ligne sans fin n'est pas gardée en attente. */
const MAX_PENDING = 64 * 1024;

const startsWithFrom = (bytes: Uint8Array, at: number) =>
  FROM.every((byte, i) => bytes[at + i] === byte);

/** Enveloppe et date au plus : au-delà, les expressions qui les lisent prendraient des secondes. */
const MAX_ENVELOPE = 1000;
const MAX_DATE = 200;

/** Une phrase peut commencer par « From » : une enveloppe porte aussi une heure et une année. */
const isEnvelope = (line: string) =>
  line.length <= MAX_ENVELOPE && /^From \S.*\d{1,2}:\d{2}(?::\d{2})?\b.*\b\d{4}\s*$/.test(line);

/** Début d'un en-tête : un nom, puis deux points. */
const isHeader = (bytes: Uint8Array) =>
  /^[!-9;-~]{1,100}:/.test(new TextDecoder().decode(bytes.subarray(0, 128)));

/** Tampon qui grandit, jusqu'à une limite ; au-delà il compte sans garder. */
function createSink(limit: number) {
  let bytes = new Uint8Array(4096);
  let length = 0;
  let size = 0;
  return {
    get size() {
      return size;
    },
    push(part: Uint8Array) {
      size += part.length;
      const kept = Math.min(part.length, limit - length);
      if (kept <= 0) return;
      if (length + kept > bytes.length) {
        const bigger = new Uint8Array(Math.min(limit, Math.max(length + kept, bytes.length * 2)));
        bigger.set(bytes.subarray(0, length));
        bytes = bigger;
      }
      bytes.set(kept === part.length ? part : part.subarray(0, kept), length);
      length += kept;
    },
    /** Contenu, sans les `cut` derniers octets reçus. */
    take(cut: number) {
      const total = size - cut;
      return {
        raw: bytes.slice(0, Math.min(length, total)),
        size: total,
        complete: total <= limit,
      };
    },
  };
}

const CRLF = new Uint8Array([CR, LF]);

/** Messages d'un fichier, un par un. `maxBytes` : ce qui est gardé de chacun. */
export async function* readMbox(
  file: Pick<Blob, 'stream'>,
  opts: {
    maxBytes?: number;
    signal?: AbortSignal;
    /** Octets du fichier déjà lus. */
    onRead?: (bytes: number) => void;
  } = {},
): AsyncGenerator<MboxEntry> {
  const maxBytes = opts.maxBytes ?? Infinity;
  const reader = (file.stream() as ReadableStream<Uint8Array>).getReader();
  let pending = new Uint8Array(0);
  /** Position dans le fichier du début de `pending`. */
  let position = 0;
  /** Vrai si `pending` commence une ligne, et non la suite d'une ligne trop longue. */
  let lineStart = true;
  let blankBefore = true as boolean;
  let current: { envelope: string; sink: ReturnType<typeof createSink> } | null = null;

  /** Enveloppe sans ligne vide devant elle : la ligne suivante dira si un message commence. */
  let held: { envelope: string; bytes: Uint8Array; at: number } | null = null as typeof held;

  /** La ligne vide qui sépare deux messages, ou clôt le fichier, n'est pas au message. */
  const finish = (end: number, cut: number): MboxEntry[] =>
    current === null ? [] : [{ envelope: current.envelope, ...current.sink.take(cut), end }];

  /** Range une ligne, fin comprise ; rend le message qu'elle termine. */
  function line(bytes: Uint8Array, at: number, ended: boolean): MboxEntry[] {
    if (held === null) return store(bytes, at, ended);
    return [...settle(bytes), ...store(bytes, at, ended)];
  }

  /** Tranche l'enveloppe en attente : un message commence, ou c'était du texte. */
  function settle(next: Uint8Array | null): MboxEntry[] {
    if (held === null) return [];
    const { envelope, bytes, at } = held;
    held = null;
    if (next === null || !isHeader(next)) {
      current?.sink.push(bytes);
      current?.sink.push(CRLF);
      return [];
    }
    const done = finish(at, 0);
    current = { envelope, sink: createSink(maxBytes) };
    return done;
  }

  function store(bytes: Uint8Array, at: number, ended: boolean): MboxEntry[] {
    let end = bytes.length;
    if (ended) end -= bytes[end - 2] === CR ? 2 : 1;
    if (lineStart) {
      const skip = at === 0 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
      if (startsWithFrom(bytes, skip)) {
        const envelope = new TextDecoder().decode(bytes.subarray(skip, end));
        if (isEnvelope(envelope)) {
          if (!blankBefore && current !== null) {
            if (!ended) return keep(bytes, end, ended);
            // Des boîtes anciennes, ou mises bout à bout, n'ont pas de ligne vide entre deux messages.
            held = { envelope, bytes: bytes.slice(0, end), at };
            return [];
          }
          const done = finish(at, blankBefore ? 2 : 0);
          current = { envelope, sink: createSink(maxBytes) };
          blankBefore = false;
          return done;
        }
      }
      blankBefore = ended && end === 0;
    } else blankBefore = false;
    return keep(bytes, end, ended);
  }

  function keep(bytes: Uint8Array, end: number, ended: boolean): MboxEntry[] {
    if (current === null) return [];
    let from = 0;
    if (lineStart && bytes[0] === GT) {
      let quotes = 1;
      while (bytes[quotes] === GT) quotes += 1;
      if (startsWithFrom(bytes, quotes)) from = 1;
    }
    current.sink.push(bytes.subarray(from, end));
    if (ended) current.sink.push(CRLF);
    return [];
  }

  try {
    for (;;) {
      opts.signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      opts.onRead?.(position + pending.length + value.length);
      let bytes = value;
      if (pending.length > 0) {
        bytes = new Uint8Array(pending.length + value.length);
        bytes.set(pending);
        bytes.set(value, pending.length);
      }
      let start = 0;
      for (;;) {
        const newline = bytes.indexOf(LF, start);
        if (newline === -1) break;
        yield* line(bytes.subarray(start, newline + 1), position + start, true);
        lineStart = true;
        start = newline + 1;
      }
      // Ligne sans fin : rangée par morceaux. Un CR final attend de savoir si un LF le suit.
      let rest = bytes.length - start;
      if (rest > MAX_PENDING) {
        if (bytes[bytes.length - 1] === CR) rest -= 1;
        yield* line(bytes.subarray(start, start + rest), position + start, false);
        lineStart = false;
        start += rest;
      }
      pending = bytes.slice(start);
      position += start;
    }
    if (pending.length > 0) yield* line(pending, position, false);
    yield* settle(null);
    yield* finish(position + pending.length, blankBefore ? 2 : 0);
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** En-têtes lus au plus. */
export const MAX_HEADER_BYTES = 256 * 1024;

/** En-têtes d'un message, dans l'ordre, lignes repliées réunies ; noms en minuscules. */
function headersOf(raw: Uint8Array): [name: string, value: string][] {
  const start = new TextDecoder().decode(raw.subarray(0, MAX_HEADER_BYTES));
  const end = start.startsWith('\r\n') ? 0 : start.indexOf('\r\n\r\n');
  const head = end === -1 ? start : start.slice(0, end);
  return head
    .replace(/\r\n(?=[ \t])/g, '')
    .split('\r\n')
    .flatMap((line): [string, string][] => {
      const colon = line.indexOf(':');
      return colon <= 0 ? [] : [[line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim()]];
    });
}

function decodedBytes(encoding: string, content: string): Uint8Array {
  if (encoding.toLowerCase() === 'b') {
    try {
      return Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
    } catch {
      return new Uint8Array(0);
    }
  }
  const plain = content
    .replaceAll('_', ' ')
    .replace(/=([0-9a-f]{2})/gi, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

/** Mots encodés (RFC 2047) ; ceux qui se suivent sont réunis avant décodage, une lettre peut être coupée. */
function decodeWords(value: string): string {
  const WORD = /=\?([^?*\s]+)(?:\*[^?\s]*)?\?([bq])\?([^?]*)\?=/gi;
  return value.replace(
    /=\?[^?\s]+\?[bq]\?[^?]*\?=(?:[ \t]*=\?[^?\s]+\?[bq]\?[^?]*\?=)*/gi,
    (group) => {
      let text = '';
      let charset = '';
      let parts: number[] = [];
      const flush = () => {
        if (parts.length === 0) return;
        try {
          text += new TextDecoder(charset).decode(Uint8Array.from(parts));
        } catch {
          text += new TextDecoder().decode(Uint8Array.from(parts));
        }
        parts = [];
      };
      for (const [, name = '', encoding = '', content = ''] of group.matchAll(WORD)) {
        if (name.toLowerCase() !== charset) flush();
        charset = name.toLowerCase();
        for (const byte of decodedBytes(encoding, content)) parts.push(byte);
      }
      flush();
      return text;
    },
  );
}

/** Liste séparée par des virgules, dont un élément entre guillemets peut en contenir. */
function splitLabels(value: string): string[] {
  return [...value.matchAll(/\s*"((?:[^"\\]|\\.)*)"|[^,]+/g)]
    .map(([whole, quoted]) =>
      (quoted === undefined ? whole : quoted.replace(/\\(.)/g, '$1')).trim(),
    )
    .filter((label) => label !== '');
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const ZONES: Record<string, number> = {
  est: -5,
  edt: -4,
  cst: -6,
  cdt: -5,
  mst: -7,
  mdt: -6,
  pst: -8,
  pdt: -7,
};

/**
 * Date d'une enveloppe ou d'un en-tête, au format de JMAP. `Date.parse` ne lit pas ces formes de la même
 * façon dans tous les navigateurs.
 */
export function parseMailDate(written: string): string | null {
  const value = written.slice(0, MAX_DATE);
  const time = /\b(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(value);
  const dayFirst = /\b(\d{1,2})[ -]+([a-z]{3})[a-z]*[ -]+(\d{4}|\d{2})\b/i.exec(value);
  const monthFirst = /\b([a-z]{3}) +(\d{1,2}) .*\b(\d{4})\b/i.exec(value);
  const [day, name, digits] =
    dayFirst !== null
      ? [dayFirst[1], dayFirst[2], dayFirst[3]]
      : [monthFirst?.[2], monthFirst?.[1], monthFirst?.[3]];
  if (time === null || day === undefined || name === undefined || digits === undefined) return null;
  const month = MONTHS.indexOf(name.toLowerCase());
  const short = Number(digits);
  const year = digits.length === 4 ? short : short + (short < 70 ? 2000 : 1900);
  const [hours, minutes, seconds] = [Number(time[1]), Number(time[2]), Number(time[3] ?? 0)];
  if (month === -1 || year < 1970 || year > 2099 || hours > 23 || minutes > 59 || seconds > 60) {
    return null;
  }
  const local = new Date(Date.UTC(year, month, Number(day), hours, minutes, seconds));
  if (local.getUTCDate() !== Number(day) && seconds < 60) return null;
  const after = value.slice(time.index + time[0].length);
  const offset = /([+-])(\d{2}):?(\d{2})\b/.exec(after);
  const zone = /^\s*([a-z]{3})\b/i.exec(after)?.[1]?.toLowerCase() ?? '';
  const shift =
    offset === null
      ? (ZONES[zone] ?? 0) * 60
      : (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3]));
  const utc = new Date(local.getTime() - shift * 60_000);
  // L'année peut changer avec le fuseau.
  return utc.getTime() < 0 || utc.getUTCFullYear() > 2099
    ? null
    : `${utc.toISOString().slice(0, 19)}Z`;
}

export interface MessageFacts {
  /** Libellés de Gmail ; `null` si le fichier n'en porte pas. */
  labels: string[] | null;
  /** État gardé par Thunderbird, `null` dans un export de Gmail ; `expunged` : supprimé, mais encore dans le fichier. */
  mozilla: { seen: boolean; answered: boolean; flagged: boolean; expunged: boolean } | null;
  /** Date de réception, à la seconde. */
  receivedAt: string | null;
  subject: string;
}

/** Ce que l'import doit savoir d'un message, lu dans ses en-têtes seulement. */
export function describeMessage(entry: MboxEntry): MessageFacts {
  const headers = headersOf(entry.raw);
  const first = (name: string) => headers.find(([key]) => key === name)?.[1];
  const labels = first('x-gmail-labels');
  const status = parseInt(first('x-mozilla-status') ?? '', 16);
  const received = first('received');
  // Thunderbird écrit « From - » et la date du téléchargement.
  const envelope = entry.envelope.startsWith('From - ') ? null : parseMailDate(entry.envelope);
  return {
    labels: labels === undefined ? null : splitLabels(decodeWords(labels)),
    // Dans un export de Gmail, cet en-tête vient de l'expéditeur ou d'un ancien logiciel : il ne dit rien.
    mozilla:
      Number.isNaN(status) || labels !== undefined
        ? null
        : {
            seen: (status & 1) !== 0,
            answered: (status & 2) !== 0,
            flagged: (status & 4) !== 0,
            expunged: (status & 8) !== 0,
          },
    receivedAt:
      envelope ??
      (received === undefined
        ? null
        : parseMailDate(received.slice(received.lastIndexOf(';') + 1))) ??
      parseMailDate(first('date') ?? ''),
    subject: decodeWords(first('subject') ?? ''),
  };
}
