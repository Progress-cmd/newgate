// Pose ou retire le mot de passe d'un PDF ou d'un document Office (D-115), dans un fil séparé : ces bibliothèques lisent
// un contenu non fiable, d'un seul tenant et sans jamais rendre la main.
import { Worker } from 'node:worker_threads';
import type { ProtectableKind } from '../domain/protection.ts';

export type CipherFailure =
  | 'broken-document'
  | 'wrong-password'
  /** Le modifier casserait sa signature. */
  | 'signed-document'
  | 'already-protected'
  | 'not-protected';

export class DocumentCipherError extends Error {
  readonly reason: CipherFailure;

  constructor(reason: CipherFailure) {
    super(`Document refusé (${reason})`);
    this.name = 'DocumentCipherError';
    this.reason = reason;
  }
}

/** De core vers le fil. */
export interface CipherOrder {
  action: 'protect' | 'unprotect';
  kind: ProtectableKind;
  bytes: Uint8Array<ArrayBuffer>;
  password: string;
}
/** Du fil vers core. */
export type CipherAnswer =
  { type: 'done'; bytes: Uint8Array } | { type: 'failed'; reason: CipherFailure };

const MAX_HEAP_MB = 256;
const TIMEOUT_MS = 120_000;

/** Le document chiffré ou déchiffré. `order.bytes` est cédé au fil : illisible ensuite. */
export function runCipher(
  order: CipherOrder,
  opts: { signal?: AbortSignal; timeoutMs?: number; workerUrl?: URL } = {},
): Promise<Uint8Array> {
  const { signal } = opts;
  signal?.throwIfAborted();
  const worker = new Worker(
    opts.workerUrl ?? new URL('./document-cipher-worker.ts', import.meta.url),
    {
      resourceLimits: { maxOldGenerationSizeMb: MAX_HEAP_MB, stackSizeMb: 4 },
      // Rien de l'environnement de core (secrets) dans ce fil.
      env: {},
      stdout: true,
      stderr: true,
    },
  );
  worker.unref();
  return new Promise<Uint8Array>((resolve, reject) => {
    const broken = () => {
      reject(new DocumentCipherError('broken-document'));
    };
    const timer = setTimeout(broken, opts.timeoutMs ?? TIMEOUT_MS);
    const abort = () => {
      reject(signal?.reason instanceof Error ? signal.reason : new Error('arrêt demandé'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    worker.on('message', (answer: CipherAnswer) => {
      if (answer.type === 'done') resolve(answer.bytes);
      else reject(new DocumentCipherError(answer.reason));
    });
    // Mémoire épuisée ou erreur imprévue : c'est le document qui est en cause.
    worker.on('error', broken);
    worker.on('exit', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      broken();
    });
    worker.postMessage(order, [order.bytes.buffer]);
  }).finally(() => worker.terminate());
}
