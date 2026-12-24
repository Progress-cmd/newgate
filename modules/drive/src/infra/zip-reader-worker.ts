// Fil séparé : lit la table des matières d'une archive, décompresse et déchiffre (D-113). Aucun accès au réseau, à la
// base ni au stockage : les octets de l'archive arrivent par messages, les contenus repartent de même.
import { parentPort } from 'node:worker_threads';
import * as zipjs from '@zip.js/zip.js';
import type { ListedEntry } from '../domain/extraction.ts';
import type { FromWorker, ToWorker, ZipFailure } from './zip-reader.ts';

const port = parentPort;
if (port === null) throw new Error('à lancer dans un fil séparé');
const say = (message: FromWorker) => {
  port.postMessage(message);
};

zipjs.configure({ useWebWorkers: false });

/** File d'attente d'un seul lecteur. */
class Inbox<T> {
  #items: T[] = [];
  #wake: (() => void) | null = null;

  put(item: T): void {
    this.#items.push(item);
    this.#wake?.();
  }
  async next(): Promise<T> {
    for (;;) {
      const item = this.#items.shift();
      if (item !== undefined) return item;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }
}
// Deux files : la bibliothèque lit d'avance, un morceau peut donc être demandé avant que des octets arrivent.
const bytesInbox = new Inbox<Uint8Array>();
const orders = new Inbox<Exclude<ToWorker, { type: 'bytes' }>>();
port.on('message', (message: ToWorker) => {
  if (message.type === 'bytes') bytesInbox.put(message.bytes);
  else orders.put(message);
});

/** Plages demandées à core, une à la fois. */
class RemoteReader extends zipjs.Reader<null> {
  #last: Promise<unknown> = Promise.resolve();

  constructor(size: number) {
    super(null);
    this.size = size;
  }

  override readUint8Array(start: number, length: number): Promise<Uint8Array> {
    const result = this.#last.then(() => {
      say({ type: 'need', start, length: Math.max(0, Math.min(length, this.size - start)) });
      return bytesInbox.next();
    });
    this.#last = result.catch(() => undefined);
    return result;
  }
}

// Page de code 850, celle des vieux ZIP de Windows en Europe de l'Ouest : octets 0x80 à 0xFF.
const CP850 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

function decodeName(raw: Uint8Array): string {
  try {
    // UTF-8 valide : c'en est, que l'archive le dise ou non (macOS ne le dit pas).
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
  } catch {
    return Array.from(raw, (b) =>
      b < 0x80 ? String.fromCharCode(b) : (CP850[b - 0x80] ?? '?'),
    ).join('');
  }
}

const FILE_TYPE = 0o170000;
function kindOf(entry: zipjs.Entry): ListedEntry['kind'] {
  const type = (entry.unixMode ?? 0) & FILE_TYPE;
  if (entry.symlink || (type !== 0 && type !== 0o100000 && type !== 0o040000)) return 'other';
  return entry.directory ? 'folder' : 'file';
}

const STORE = 0;
const DEFLATE = 8;

function reasonOf(error: unknown): ZipFailure {
  const message = error instanceof Error ? error.message : '';
  if (message === zipjs.ERR_INVALID_PASSWORD) return 'wrong-password';
  if (message === zipjs.ERR_ENCRYPTED) return 'password-required';
  return 'broken';
}

async function run(): Promise<void> {
  const open = await orders.next();
  if (open.type !== 'open') return;
  const { password } = open;
  const zip = new zipjs.ZipReader(new RemoteReader(open.size), {
    decodeText: (raw, _encoding, type) => (type === 'filename' ? decodeName(raw) : ''),
    // Les chemins sont jugés par `planExtraction`, sur ce que l'archive dit vraiment.
    filenameValidation: 'tolerant',
    checkCrc32: true,
    checkAuthenticationCode: true,
  });
  const entries = await zip.getEntries();
  const supported = (e: zipjs.Entry) =>
    e.compressionMethod === STORE || e.compressionMethod === DEFLATE;
  const locked = entries.find((e) => !e.directory && e.encrypted && supported(e));
  if (locked !== undefined && !locked.directory) {
    if (password === undefined) throw new Error(zipjs.ERR_ENCRYPTED);
    await locked.getData(new zipjs.Uint8ArrayWriter(), { password, checkPasswordOnly: true });
  }
  say({
    type: 'listed',
    entries: entries.map((e) => ({
      path: e.filename,
      kind: kindOf(e),
      sizeBytes: e.uncompressedSize,
      compressedBytes: e.compressedSize,
      offset: e.offset,
      supported: supported(e),
    })),
  });

  for (;;) {
    const asked = await orders.next();
    if (asked.type !== 'read') throw new Error('demande inattendue');
    const entry = entries[asked.entry];
    if (entry === undefined || entry.directory) throw new Error('entrée inconnue');
    // Le premier morceau répond à `read`, chacun des suivants à un `more` : la mémoire ne dépend pas de la taille.
    let first = true;
    const asks = async () => {
      if (!first && (await orders.next()).type !== 'more') throw new Error('demande inattendue');
      first = false;
    };
    await entry.getData(
      new WritableStream<Uint8Array>({
        async write(bytes) {
          await asks();
          say({ type: 'chunk', bytes });
        },
      }),
      password === undefined ? {} : { password },
    );
    await asks();
    say({ type: 'end' });
  }
}

run().catch((error: unknown) => {
  say({ type: 'failed', reason: reasonOf(error) });
});
