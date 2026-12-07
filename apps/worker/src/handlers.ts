import type { EventHandlers } from '@newgate/platform';

/**
 * Gestionnaires d'événements des modules, par type d'événement. Les modules y brancheront leurs
 * gestionnaires (`src/jobs/`) à partir de la phase 1. Un événement sans gestionnaire est acquitté (D-36).
 */
export const HANDLERS: EventHandlers = {};
