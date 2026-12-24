// Redirections et absence tiennent dans un seul script de Stalwart, réécrit en entier. De deux écritures
// simultanées, la seconde est refusée (`forbidden`, « please try again ») : la relire et recommencer.
import { z } from 'zod';
import { StalwartUnavailableError } from '../domain/errors.ts';

const TRIES = 6;
const refusals = z
  .record(z.string(), z.object({ type: z.string() }))
  .nullish()
  .catch(null);

class ScriptConflictError extends StalwartUnavailableError {}

/** Lève l'erreur que `retryConflict` rattrape si l'un des refus vient d'une écriture concurrente. */
export function throwIfConflict(...refused: unknown[]): void {
  const types = refused.flatMap((map) =>
    Object.values(refusals.parse(map) ?? {}).map(({ type }) => type),
  );
  if (types.includes('forbidden')) throw new ScriptConflictError('écritures concurrentes');
}

/** `task` relit ce qu'elle change : elle peut être rejouée en entier. */
export async function retryConflict<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      if (!(error instanceof ScriptConflictError) || attempt === TRIES) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * (20 + Math.random() * 40)));
    }
  }
}
