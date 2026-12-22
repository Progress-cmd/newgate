// Point d'entrée de @newgate/worker : exécution des outbox des modules (D-31, D-36).
import {
  type ClaimFilter,
  type EventHandlers,
  MAX_ATTEMPTS,
  type OutboxRelay,
  retryDelaySeconds,
} from '@newgate/platform';
import { setTimeout as delay } from 'node:timers/promises';
import type { Logger } from 'pino';

export { loadWorkerConfig, type WorkerConfig } from './config.ts';
export { createHandlers, HANDLERS } from './handlers.ts';

export { MAX_ATTEMPTS, retryDelaySeconds };

/**
 * Voie : sa propre sélection d'événements, sa taille de lot et son bail. Chaque voie tourne dans sa boucle :
 * un gestionnaire lent (analyse d'un gros contenu) ne retarde pas les autres voies (D-89).
 */
export interface Lane {
  name: string;
  filter: ClaimFilter;
  batchSize: number;
  leaseSeconds: number;
}

export interface WorkerSource {
  module: string;
  relay: OutboxRelay;
}

export interface Worker {
  /** Un passage de chaque voie sur chaque outbox : réserve un lot, l'exécute, acquitte ou diffère. */
  runOnce(): Promise<{ delivered: number; failed: number }>;
  /** Une boucle par voie jusqu'à l'abandon du signal ; une voie attend `pollMs` quand elle n'a rien livré. */
  run(opts: { signal: AbortSignal; pollMs: number }): Promise<void>;
}

const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

export function createWorker(opts: {
  sources: readonly WorkerSource[];
  handlers: EventHandlers;
  logger: Logger;
  /** Taille de lot et bail de la voie par défaut. */
  batchSize?: number;
  leaseSeconds?: number;
  /** Voies à part (analyse) ; la voie par défaut prend tous les autres types. */
  lanes?: readonly Lane[];
  /**
   * Types qu'aucune voie ne réclame : leurs événements attendent dans l'outbox au lieu d'être acquittés sans
   * gestionnaire (analyse non configurée : un contenu doit rester `pending`, et sa tâche d'analyse ne se perd pas).
   */
  reservedTypes?: readonly string[];
}): Worker {
  const log = opts.logger;
  const reserved = [
    ...(opts.lanes ?? []).flatMap((lane) => lane.filter.types ?? []),
    ...(opts.reservedTypes ?? []),
  ];
  const lanes: readonly Lane[] = [
    {
      name: 'default',
      filter: reserved.length === 0 ? {} : { excludeTypes: reserved },
      batchSize: opts.batchSize ?? 50,
      leaseSeconds: opts.leaseSeconds ?? 60,
    },
    ...(opts.lanes ?? []),
  ];

  async function runSource({ module, relay }: WorkerSource, lane: Lane) {
    let events;
    try {
      events = await relay.claim(lane.batchSize, lane.leaseSeconds, lane.filter);
    } catch (error) {
      // Base du module inaccessible : on passe aux autres modules.
      log.warn({ module, lane: lane.name, error: errorName(error) }, 'outbox inaccessible');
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
        const name = errorName(error);
        const buried = event.attempts >= MAX_ATTEMPTS;
        // Jamais le payload ni le message d'erreur : ils peuvent contenir des données.
        log[buried ? 'error' : 'warn'](
          {
            module,
            lane: lane.name,
            eventId: event.id,
            type: event.type,
            attempts: event.attempts,
            error: name,
            ...(buried ? { failedQueue: true } : {}),
          },
          buried
            ? 'gestionnaire d’événement en échec : événement mis dans la file des échecs'
            : 'gestionnaire d’événement en échec',
        );
        try {
          if (buried) await relay.bury(event.id, name);
          else await relay.retryLater(event.id, retryDelaySeconds(event.attempts));
        } catch (reportError) {
          // Non reporté : il reviendra après le bail, comme avant (au moins une fois).
          log.warn({ module, lane: lane.name, error: errorName(reportError) }, 'report impossible');
        }
      }
    }
    if (done.length === 0) return { delivered: 0, failed };
    try {
      await relay.ack(done);
    } catch (error) {
      // Non acquittés : ils reviendront après le bail (au moins une fois).
      log.warn({ module, lane: lane.name, error: errorName(error) }, 'acquittement impossible');
      return { delivered: 0, failed };
    }
    return { delivered: done.length, failed };
  }

  async function runLane(lane: Lane) {
    let delivered = 0;
    let failed = 0;
    for (const source of opts.sources) {
      const result = await runSource(source, lane);
      delivered += result.delivered;
      failed += result.failed;
    }
    return { delivered, failed };
  }

  async function runOnce() {
    const results = await Promise.all(lanes.map(runLane));
    return {
      delivered: results.reduce((sum, r) => sum + r.delivered, 0),
      failed: results.reduce((sum, r) => sum + r.failed, 0),
    };
  }

  return {
    runOnce,
    async run({ signal, pollMs }) {
      const loop = async (lane: Lane) => {
        while (!signal.aborted) {
          const { delivered } = await runLane(lane);
          // Signal déjà levé : delay rejette aussitôt, la boucle se termine.
          if (delivered === 0) {
            await delay(pollMs, undefined, { signal }).catch(() => undefined);
          }
        }
      };
      await Promise.all(lanes.map(loop));
    },
  };
}
