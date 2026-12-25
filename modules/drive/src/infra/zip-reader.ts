// Lecture d'une archive ZIP non fiable (D-113). Le format, la décompression et le déchiffrement se passent dans un fil
// séparé, sans secret ni environnement, à mémoire bornée : une archive faite pour nuire n'arrête que ce fil. Celui-ci
// ne lit rien lui-même : il demande des plages d'octets, et ce fichier les lui donne.
import { Worker } from 'node:worker_threads';
import type { ListedEntry } from '../domain/extraction.ts';
import { stopWorker } from './stop-worker.ts';

/** Octets de l'archive, lus par plages. */
export interface ZipSource {
  size: number;
  read(start: number, length: number): Promise<Uint8Array>;
}

export type ZipFailure = 'broken' | 'password-required' | 'wrong-password';

export class ZipReadError extends Error {
  readonly reason: ZipFailure;

  constructor(reason: ZipFailure) {
    super(`Archive illisible (${reason})`);
    this.name = 'ZipReadError';
    this.reason = reason;
  }
}

export interface OpenedZip {
  entries: ListedEntry[];
  /**
   * Contenu de l'entrée de ce rang : exactement la taille annoncée, empreinte vérifiée, sinon le flux échoue. Une
   * lecture à la fois, finie ou annulée avant la suivante.
   */
  read(entry: number): ReadableStream<Uint8Array>;
  close(): Promise<void>;
}

/** Du fil vers core. */
export type FromWorker =
  | { type: 'need'; start: number; length: number }
  | { type: 'listed'; entries: ListedEntry[] }
  | { type: 'chunk'; bytes: Uint8Array }
  | { type: 'end' }
  | { type: 'failed'; reason: ZipFailure };
/** De core vers le fil. */
export type ToWorker =
  | { type: 'open'; size: number; password: string | undefined }
  | { type: 'bytes'; bytes: Uint8Array }
  | { type: 'read'; entry: number }
  | { type: 'more' };

/**
 * Plage la plus longue qu'une archive peut faire lire d'un coup. La table des matières se lit entière : 10 000 lignes
 * aux noms très longs y tiennent, et une table annoncée plus grande est refusée avant d'occuper la mémoire.
 */
const MAX_READ_BYTES = 16 * 2 ** 20;
const MAX_HEAP_MB = 192;
/** Silence du fil au plus, quand c'est à lui de répondre. */
const STALL_MS = 60_000;

const WORKER_URL = new URL('./zip-reader-worker.ts', import.meta.url);

export async function openZip(
  source: ZipSource,
  opts: {
    password?: string;
    signal?: AbortSignal;
    stallMs?: number;
    /** Pour les tests. */
    workerUrl?: URL;
  } = {},
): Promise<OpenedZip> {
  opts.signal?.throwIfAborted();
  const worker = new Worker(opts.workerUrl ?? WORKER_URL, {
    resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, stackSizeMb: 4 },
    // Rien de l'environnement de core (secrets) dans ce fil.
    env: {},
    stdout: true,
    stderr: true,
  });
  worker.unref();

  /** Première cause d'arrêt : elle explique toutes les suivantes. */
  let failure: Error | null = null;
  let waiting: { resolve: (m: FromWorker) => void; reject: (e: Error) => void } | null = null;
  let serving = false;
  let timer: NodeJS.Timeout | undefined;

  function fail(error: Error): void {
    clearTimeout(timer);
    failure ??= error;
    waiting?.reject(failure);
    waiting = null;
    void stopWorker(worker);
  }
  /** Le délai ne court que si l'on attend le fil, et que lui n'attend pas des octets d'ici. */
  function send(message: ToWorker): void {
    clearTimeout(timer);
    if (waiting !== null && !serving) {
      timer = setTimeout(() => {
        fail(new ZipReadError('broken'));
      }, opts.stallMs ?? STALL_MS);
    }
    worker.postMessage(message);
  }
  /** Envoie un message et attend la réponse ; les plages demandées entre-temps sont servies ici. */
  function ask(message: ToWorker): Promise<FromWorker> {
    return new Promise((resolve, reject) => {
      if (failure !== null) {
        reject(failure);
        return;
      }
      waiting = { resolve, reject };
      send(message);
    });
  }
  async function serve(start: number, length: number): Promise<void> {
    const inside =
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(length) &&
      start >= 0 &&
      length >= 0 &&
      length <= MAX_READ_BYTES &&
      start + length <= source.size;
    if (!inside) {
      fail(new ZipReadError('broken'));
      return;
    }
    serving = true;
    try {
      const bytes = length === 0 ? new Uint8Array() : await source.read(start, length);
      serving = false;
      if (failure === null) send({ type: 'bytes', bytes });
    } catch (error) {
      fail(error instanceof Error ? error : new Error('lecture impossible', { cause: error }));
    }
  }

  worker.on('message', (message: FromWorker) => {
    // Il a répondu. Le stockage et le lecteur ont leurs propres délais.
    clearTimeout(timer);
    if (failure !== null) return;
    if (message.type === 'need') void serve(message.start, message.length);
    else if (message.type === 'failed') fail(new ZipReadError(message.reason));
    else {
      waiting?.resolve(message);
      waiting = null;
    }
  });
  // Mémoire épuisée ou erreur imprévue : c'est l'archive qui est en cause.
  worker.on('error', () => {
    fail(new ZipReadError('broken'));
  });
  worker.on('exit', () => {
    fail(new ZipReadError('broken'));
  });
  const abort = () => {
    fail(opts.signal?.reason instanceof Error ? opts.signal.reason : new Error('lecture annulée'));
  };
  opts.signal?.addEventListener('abort', abort, { once: true });

  const listed = await ask({ type: 'open', size: source.size, password: opts.password });
  if (listed.type !== 'listed') throw new ZipReadError('broken');
  const { entries } = listed;

  return {
    entries,
    read(entry) {
      const size = entries[entry]?.sizeBytes ?? 0;
      let received = 0;
      let started = false;
      return new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            const answer = await ask(started ? { type: 'more' } : { type: 'read', entry });
            started = true;
            if (answer.type === 'chunk') received += answer.bytes.length;
            // La taille annoncée a servi à réserver l'espace : un octet de plus ou de moins condamne l'archive.
            if (received > size || (answer.type === 'end' && received !== size)) {
              const error = new ZipReadError('broken');
              fail(error);
              throw error;
            }
            if (answer.type === 'chunk') controller.enqueue(answer.bytes);
            else controller.close();
          },
          // Un contenu abandonné en route laisse le fil au milieu d'une entrée : il ne resservira pas.
          cancel() {
            fail(new Error('lecture abandonnée'));
          },
        },
        { highWaterMark: 0 },
      );
    },
    async close() {
      opts.signal?.removeEventListener('abort', abort);
      fail(new Error('archive fermée'));
      await stopWorker(worker);
    },
  };
}
