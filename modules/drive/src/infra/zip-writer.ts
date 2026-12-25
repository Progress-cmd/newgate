// Archive ZIP compressée, chiffrée au besoin (D-113, D-114), écrite en flux dans un fil séparé : le chiffrement est en
// JavaScript et retarderait toutes les requêtes de core. Un contenu ouvert à la fois, aucun fichier temporaire.
import { Worker } from 'node:worker_threads';
import { stopWorker } from './stop-worker.ts';
import { wallClock, type ZipInput, ZipSizeMismatchError } from './zip.ts';

/** De core vers le fil. */
export type ToWriter =
  | { type: 'open'; password: string | undefined }
  | {
      type: 'entry';
      path: string;
      modifiedAt: Date;
      /** Heure de l'horloge, au format MS-DOS. */
      dosDate: number;
      /** Nul : un dossier. */
      size: number | null;
    }
  | { type: 'chunk'; bytes: Uint8Array }
  | { type: 'finish' }
  /** Le morceau d'archive a été lu : le suivant peut venir. */
  | { type: 'drained' };
/** Du fil vers core. `ready` : le message précédent est traité. */
export type FromWriter =
  { type: 'ready' } | { type: 'out'; bytes: Uint8Array } | { type: 'end' } | { type: 'failed' };

const MAX_HEAP_MB = 192;

/** Date et heure du format, à deux secondes près ; `local` a pour heure locale celle à écrire. */
function dosDate(local: Date): number {
  const year = Math.min(Math.max(local.getFullYear(), 1980), 2107) - 1980;
  const day = (year << 9) | ((local.getMonth() + 1) << 5) | local.getDate();
  const time = (local.getHours() << 11) | (local.getMinutes() << 5) | (local.getSeconds() >> 1);
  return day * 2 ** 16 + time;
}

/**
 * L'archive de ces éléments, lus un par un au rythme du lecteur. Toute erreur (source, taille, arrêt demandé) fait
 * échouer le flux : une archive incomplète ne se termine jamais normalement. `timeZone` : fuseau des dates.
 */
export function compressZip(
  inputs: (left: AbortSignal) => AsyncIterable<ZipInput>,
  opts: { password?: string; timeZone?: string; signal?: AbortSignal } = {},
): ReadableStream<Uint8Array> {
  const clock = wallClock(opts.timeZone);
  const left = new AbortController();
  const worker = new Worker(new URL('./zip-writer-worker.ts', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, stackSizeMb: 4 },
    env: {},
    stdout: true,
    stderr: true,
  });
  worker.unref();

  let failure: Error | null = null;
  let source: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let ready: { resolve: () => void; reject: (e: Error) => void } | null = null;
  let output!: ReadableStreamDefaultController<Uint8Array>;
  let drained: (() => void) | null = null;

  function stop(error: Error, told = false): void {
    if (failure !== null) return;
    failure = error;
    opts.signal?.removeEventListener('abort', abort);
    left.abort();
    ready?.reject(error);
    void source?.cancel(error).catch(() => undefined);
    void stopWorker(worker);
    if (!told) output.error(error);
  }
  function abort(): void {
    stop(opts.signal?.reason instanceof Error ? opts.signal.reason : new Error('arrêt demandé'));
  }

  /** Envoie un message et attend que le fil l'ait traité. */
  function ask(message: ToWriter): Promise<void> {
    return new Promise((resolve, reject) => {
      if (failure !== null) {
        reject(failure);
        return;
      }
      ready = { resolve, reject };
      worker.postMessage(message);
    });
  }

  async function write({ path, modifiedAt, body, size = 0 }: ZipInput): Promise<void> {
    const entry = { type: 'entry', path, modifiedAt, dosDate: dosDate(clock(modifiedAt)) } as const;
    if (body === undefined) {
      await ask({ ...entry, size: null });
      return;
    }
    source = body.getReader();
    await ask({ ...entry, size });
    let received = 0;
    for (;;) {
      const { done, value } = await source.read();
      if (done) break;
      received += value.length;
      if (received > size) throw new ZipSizeMismatchError();
      if (value.length > 0) await ask({ type: 'chunk', bytes: value });
    }
    source = null;
    if (received !== size) throw new ZipSizeMismatchError();
  }

  async function run(): Promise<void> {
    await ask({ type: 'open', password: opts.password });
    for await (const input of inputs(left.signal)) {
      if (left.signal.aborted) {
        await input.body?.cancel();
        return;
      }
      await write(input);
    }
    await ask({ type: 'finish' });
  }

  worker.on('message', (message: FromWriter) => {
    if (failure !== null) return;
    switch (message.type) {
      case 'ready':
        ready?.resolve();
        break;
      case 'out':
        drained = () => {
          worker.postMessage({ type: 'drained' } satisfies ToWriter);
        };
        output.enqueue(message.bytes);
        break;
      case 'end':
        output.close();
        stop(new Error('archive finie'), true);
        break;
      default:
        stop(new Error("écriture de l'archive impossible"));
    }
  });
  worker.on('error', (error) => {
    stop(new Error("écriture de l'archive impossible", { cause: error }));
  });
  worker.on('exit', () => {
    stop(new Error("écriture de l'archive interrompue"));
  });

  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        output = controller;
        if (opts.signal?.aborted === true) {
          abort();
          return;
        }
        opts.signal?.addEventListener('abort', abort, { once: true });
        run().catch((error: unknown) => {
          stop(error instanceof Error ? error : new Error('source illisible', { cause: error }));
        });
      },
      pull() {
        drained?.();
        drained = null;
      },
      cancel() {
        stop(new Error('lecteur parti'), true);
      },
    },
    { highWaterMark: 0 },
  );
}
