import { SCAN_EVENT_TYPES } from '@newgate/module-drive';
import type { OutboxRelay } from '@newgate/platform';
import { createWorker, HANDLERS } from '@newgate/worker';
import type { createLogger } from '@newgate/platform';

/**
 * Worker du contrôle de la pile : vide les outbox sans gestionnaire d'analyse. Les événements d'analyse ne sont pas
 * réclamés (`reservedTypes`) : les acquitter sans les traiter ferait perdre l'analyse d'un contenu (D-89).
 */
export function smokeWorker(
  sources: readonly { module: string; relay: OutboxRelay }[],
  logger: ReturnType<typeof createLogger>,
) {
  return createWorker({ sources, handlers: HANDLERS, logger, reservedTypes: SCAN_EVENT_TYPES });
}
