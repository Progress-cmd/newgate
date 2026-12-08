// Point d'entrée de @newgate/worker : exécution des outbox des modules (D-31, D-36).
import type { EventHandlers, OutboxRelay } from '@newgate/platform';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';

export { loadWorkerConfig, type WorkerConfig } from './config.ts';
export { createHandlers, HANDLERS } from './handlers.ts';

/** Au-delà, un échec est journalisé au niveau error : l'événement échoue de façon répétée. */
export const ALERT_AFTER_ATTEMPTS = 10;

export interface WorkerSource {
  module: string;
  relay: OutboxRelay;
}

export interface Worker {
  /** Un passage sur chaque outbox : réserve un lot, l'exécute, acquitte ce qui a réussi. */
  runOnce(): Promise<{ delivered: number; failed: number }>;
  /** Boucle jusqu'à l'abandon du signal ; attend `pollMs` quand rien n'a été livré. */
  run(opts: { signal: AbortSignal; pollMs: number }): Promise<void>;
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

export function createWorker(opts: {
  sources: readonly WorkerSource[];
  handlers: EventHandlers;
  logger: Logger;
  batchSize?: number;
  leaseSeconds?: number;
}): Worker {
  const batchSize = opts.batchSize ?? 50;
  const leaseSeconds = opts.leaseSeconds ?? 60;
  const log = opts.logger;

  async function runSource({ module, relay }: WorkerSource) {
    let events;
    try {
      events = await relay.claim(batchSize, leaseSeconds);
    } catch (error) {
      // Base du module inaccessible : on passe aux autres modules.
      log.warn({ module, error: errorName(error) }, 'outbox inaccessible');
      return { delivered: 0, failed: 0 };
    }
    const done: string[] = [];
    let failed = 0;
    for (const event of events) {
      try {
        for (const handler of opts.handlers[event.type] ?? []) await handler(event);
        done.push(event.id);
      } catch (error) {
        failed += 1;
        // Jamais le payload ni le message d'erreur : ils peuvent contenir des données.
        const level = event.attempts > ALERT_AFTER_ATTEMPTS ? 'error' : 'warn';
        log[level](
          {
            module,
            eventId: event.id,
            type: event.type,
            attempts: event.attempts,
            error: errorName(error),
          },
          'gestionnaire d’événement en échec',
        );
      }
    }
    if (done.length === 0) return { delivered: 0, failed };
    try {
      await relay.ack(done);
    } catch (error) {
      // Non acquittés : ils reviendront après le bail (au moins une fois).
      log.warn({ module, error: errorName(error) }, 'acquittement impossible');
      return { delivered: 0, failed };
    }
    return { delivered: done.length, failed };
  }

  async function runOnce() {
    let delivered = 0;
    let failed = 0;
    for (const source of opts.sources) {
      const result = await runSource(source);
      delivered += result.delivered;
      failed += result.failed;
    }
    return { delivered, failed };
  }

  return {
    runOnce,
    async run({ signal, pollMs }) {
      while (!signal.aborted) {
        const { delivered } = await runOnce();
        // Signal déjà levé : delay rejette aussitôt, la boucle se termine.
        if (delivered === 0) {
          await delay(pollMs, undefined, { signal }).catch(() => undefined);
        }
      }
    },
  };
}
