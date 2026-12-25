// Pose ou retire le mot de passe d'un PDF ou d'un document Office (D-115). Le contenu n'est pas fiable : un PDF va à
// `qpdf`, dans un processus à part ; un document Office, à une bibliothèque qui ne rend jamais la main, dans un fil.
import { Worker } from 'node:worker_threads';
import { MAX_LOCKED_BYTES } from '../domain/protection.ts';
import { type CipherFailure, type CipherOrder, DocumentCipherError } from './cipher-order.ts';
import { runPdfCipher } from './pdf-cipher.ts';

/** Du fil vers core. */
export type CipherAnswer =
  { type: 'done'; bytes: Uint8Array } | { type: 'failed'; reason: CipherFailure };

const MAX_HEAP_MB = 256;
const TIMEOUT_MS = 120_000;

/** Le document chiffré ou déchiffré. `order.bytes` peut être cédé au fil : illisible ensuite. */
export async function runCipher(
  order: CipherOrder,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Uint8Array> {
  const late = new AbortController();
  const timer = setTimeout(() => {
    late.abort(new DocumentCipherError('too-complex'));
  }, opts.timeoutMs ?? TIMEOUT_MS);
  const signal = AbortSignal.any([late.signal, ...(opts.signal ? [opts.signal] : [])]);
  try {
    signal.throwIfAborted();
    const { action } = order;
    const result = await (order.kind === 'pdf' ? runPdfCipher : runOffice)(order, signal);
    // Au-delà, NewGate ne pourrait plus en retirer le mot de passe.
    if (action === 'protect' && result.length > MAX_LOCKED_BYTES) {
      throw new DocumentCipherError('too-complex');
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function runOffice(order: CipherOrder, signal: AbortSignal): Promise<Uint8Array> {
  const worker = new Worker(new URL('./document-cipher-worker.ts', import.meta.url), {
    resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, stackSizeMb: 4 },
    // Rien de l'environnement de core (secrets) dans ce fil.
    env: {},
    stdout: true,
    stderr: true,
  });
  worker.unref();
  return new Promise<Uint8Array>((resolve, reject) => {
    const abort = () => {
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.on('message', (answer: CipherAnswer) => {
      if (answer.type === 'done') resolve(answer.bytes);
      else reject(new DocumentCipherError(answer.reason));
    });
    // Erreur imprévue : c'est le document qui est en cause.
    worker.on('error', (error: Error & { code?: string }) => {
      const full = error.code === 'ERR_WORKER_OUT_OF_MEMORY';
      reject(new DocumentCipherError(full ? 'too-complex' : 'broken-document'));
    });
    worker.on('exit', () => {
      signal.removeEventListener('abort', abort);
      reject(new DocumentCipherError('broken-document'));
    });
    worker.postMessage(order, [order.bytes.buffer]);
  }).finally(() => worker.terminate());
}
