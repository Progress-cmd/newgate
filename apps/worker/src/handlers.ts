import { type BlobStorage, createDriveHandlers } from '@newgate/module-drive';
import type { EventHandlers } from '@newgate/platform';

/**
 * Gestionnaires d'événements des modules, par type d'événement. Un événement sans gestionnaire est
 * acquitté (D-36). Le drive efface ses contenus S3 (D-48) quand le stockage est configuré, et analyse ses contenus
 * (D-89) quand `scan` est fourni ; sans lui, les événements d'analyse ne sont pas réclamés (voir `reservedTypes`).
 */
export function createHandlers(deps: {
  storage: BlobStorage | null;
  scan?: EventHandlers | null;
}): EventHandlers {
  if (deps.storage === null) return {};
  return { ...createDriveHandlers({ storage: deps.storage }), ...deps.scan };
}

/** Sans stockage : la pile de dev vérifie le relais sans effacer de contenu. */
export const HANDLERS: EventHandlers = createHandlers({ storage: null });
