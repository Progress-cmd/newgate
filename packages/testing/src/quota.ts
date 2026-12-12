import { availableParallelism } from 'node:os';

/** Plafond de chaque conteneur de test (processeurs, Gio) : ils échappent à celui de `tools/limits`. */
export const CONTAINER_QUOTA = { cpu: Math.min(2, availableParallelism()), memory: 1 };
