// Arrêt d'un fil séparé. `worker.terminate()` l'interrompt n'importe où ; au moment précis où il ouvre une compression,
// Node échoue sur une assertion (« close before init », node_zlib.cc) et tue tout le processus, donc `core`. Constaté
// avec Node 22 et 24. Le fil est donc prié de partir de lui-même, entre deux tâches.
import type { MessagePort, Worker } from 'node:worker_threads';

const STOP = 'stop';
/** Au-delà, le fil tourne en rond sur un contenu fait pour nuire : il n'ouvre rien, l'arrêt de force est sans risque. */
const GRACE_MS = 5_000;

const stopping = new WeakMap<Worker, Promise<void>>();

/** Fini quand le fil l'est. Peut être appelé plusieurs fois. */
export function stopWorker(worker: Worker, graceMs = GRACE_MS): Promise<void> {
  const known = stopping.get(worker);
  if (known !== undefined) return known;
  const stopped = new Promise<void>((resolve) => {
    // Déjà parti : `exit` ne viendra plus.
    if (worker.threadId === -1) {
      resolve();
      return;
    }
    const timer = setTimeout(() => void worker.terminate(), graceMs);
    worker.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    worker.postMessage(STOP);
  });
  stopping.set(worker, stopped);
  return stopped;
}

/** Dans le fil, avant tout autre écouteur : l'ordre de partir ne va pas plus loin. */
export function leaveWhenAsked(port: MessagePort): void {
  port.on('message', (message: unknown) => {
    // Dans un fil, n'arrête que lui.
    if (message === STOP) process.exit();
  });
}
