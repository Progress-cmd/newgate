// Assainissement d'un message HTML dans un worker (D-77) : le contenu hostile n'est analysé ni dans
// le fil principal de core, ni sans borne de temps et de mémoire. Un échec donne « texte seul ».
import { Worker } from 'node:worker_threads';

/** Au-delà, le message s'affiche en texte seul. */
export const MAX_HTML_BYTES = 2 * 2 ** 20;
/** Temps accordé à un message. */
const TIMEOUT_MS = 2_000;
/** Démarrage du worker (chargement de jsdom), compté à part. */
const STARTUP_TIMEOUT_MS = 15_000;
/** Tas du worker : jsdom en occupe déjà une quarantaine de Mio au repos. */
const MAX_HEAP_MB = 192;
/** Messages en attente au plus ; au-delà, texte seul. */
const MAX_QUEUE = 50;
/** Sans message pendant ce temps, le worker s'arrête et rend sa mémoire. */
const IDLE_MS = 60_000;

/** Images du même message, par `Content-ID` : URL `data:` d'une image raster. */
export type CidMap = ReadonlyMap<string, string>;

export interface SanitizeOptions {
  cids: CidMap;
  /** Garder les images distantes (en https) : choix du lecteur, message par message. */
  remoteImages: boolean;
}

export type SanitizeResult =
  | {
      /** Document complet, sûr à servir sous la CSP de l'origine de contenu. */
      html: string;
      text: string;
      /** Le message citait des images distantes. */
      remoteImages: boolean;
    }
  | { textOnly: true };

export interface Sanitizer {
  sanitize(html: string, opts: SanitizeOptions): Promise<SanitizeResult>;
  close(): Promise<void>;
}

export interface SanitizeRequest {
  html: string;
  cids: [string, string][];
  remoteImages: boolean;
}

const TEXT_ONLY = { textOnly: true } as const;

export function createSanitizer(
  opts: { timeoutMs?: number; /** Pour les tests. */ onWorker?: (worker: Worker) => void } = {},
): Sanitizer {
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  let worker: Promise<Worker> | null = null;
  let idle: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();
  let waiting = 0;

  async function start(): Promise<Worker> {
    const created = new Worker(new URL('./sanitize-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, stackSizeMb: 4 },
      // Rien de l'environnement de core (secrets) dans ce worker.
      env: {},
      stdout: true,
      stderr: true,
    });
    created.unref();
    // Un worker abandonné peut encore épuiser sa mémoire avant de s'arrêter : sans écouteur, cette
    // erreur arrêterait core.
    created.on('error', () => undefined);
    opts.onWorker?.(created);
    const ready = await once(created, STARTUP_TIMEOUT_MS);
    if (ready !== 'ready') {
      await created.terminate();
      throw new Error('worker d’assainissement indisponible');
    }
    return created;
  }

  async function discard(): Promise<void> {
    const current = worker;
    worker = null;
    await current?.then((w) => w.terminate()).catch(() => undefined);
  }

  async function process(request: SanitizeRequest): Promise<SanitizeResult> {
    clearTimeout(idle);
    try {
      worker ??= start();
      const current = await worker;
      const answer = once(current, timeoutMs);
      current.postMessage(request);
      const result = (await answer) as SanitizeResult | null;
      if (result !== null) return result;
      // Temps dépassé, mémoire épuisée ou erreur : ce worker n'est plus sûr.
      await discard();
      return TEXT_ONLY;
    } catch {
      await discard();
      return TEXT_ONLY;
    } finally {
      idle = setTimeout(() => void discard(), IDLE_MS);
      idle.unref();
    }
  }

  return {
    async sanitize(html, { cids, remoteImages }) {
      if (html.length > MAX_HTML_BYTES || Buffer.byteLength(html) > MAX_HTML_BYTES) {
        return TEXT_ONLY;
      }
      if (waiting >= MAX_QUEUE) return TEXT_ONLY;
      waiting += 1;
      // Un message à la fois : la mémoire de core reste bornée.
      const result = queue.then(() => process({ html, cids: [...cids], remoteImages }));
      queue = result.then(() => undefined);
      try {
        return await result;
      } finally {
        waiting -= 1;
      }
    },
    async close() {
      clearTimeout(idle);
      await queue;
      clearTimeout(idle);
      await discard();
    },
  };
}

/** Prochain message du worker, ou null s'il s'arrête, échoue ou dépasse le délai. */
function once(worker: Worker, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    const settle = (value: unknown) => {
      clearTimeout(timer);
      worker.off('message', settle);
      worker.off('error', fail);
      worker.off('exit', fail);
      resolve(value);
    };
    const fail = () => {
      settle(null);
    };
    const timer = setTimeout(fail, timeoutMs);
    worker.once('message', settle);
    worker.once('error', fail);
    worker.once('exit', fail);
  });
}
