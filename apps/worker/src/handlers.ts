import { type BlobStorage, createDriveHandlers } from '@newgate/module-drive';
import type { EventHandlers } from '@newgate/platform';

/**
 * Gestionnaires d'événements des modules, par type d'événement. Un événement sans gestionnaire est
 * acquitté (D-36). Le drive efface ses contenus S3 (D-48) quand le stockage est configuré.
 */
export function createHandlers(deps: { storage: BlobStorage | null }): EventHandlers {
  return deps.storage === null ? {} : { ...createDriveHandlers({ storage: deps.storage }) };
}

/** Sans stockage : la pile de dev vérifie le relais sans effacer de contenu. */
export const HANDLERS: EventHandlers = createHandlers({ storage: null });
