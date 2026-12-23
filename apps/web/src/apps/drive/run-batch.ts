// Une action sur plusieurs éléments (D-102) : des appels unitaires, quelques-uns à la fois.
import { ApiError } from '../../lib/api.ts';

const AT_ONCE = 4;
/** Attente quand un refus 429 ne dit pas combien de temps patienter. */
const DEFAULT_WAIT_S = 1;

export interface BatchResult<T> {
  /** Dans l'ordre des éléments reçus. */
  done: T[];
  failed: { item: T; error: unknown }[];
}

/**
 * Applique `act` à chaque élément, au plus `atOnce` à la fois (quatre par défaut). Un échec n'arrête pas les autres. Un refus pour
 * débit (429) met tout le lot en attente du délai annoncé, puis l'élément est repris une seule fois.
 */
export async function runBatch<T>(
  items: readonly T[],
  act: (item: T) => Promise<void>,
  atOnce = AT_ONCE,
): Promise<BatchResult<T>> {
  const outcomes: ({ ok: true } | { ok: false; error: unknown })[] = [];
  let next = 0;
  let resumeAt = 0;

  const pause = async () => {
    for (let left = resumeAt - Date.now(); left > 0; left = resumeAt - Date.now()) {
      await new Promise((resolve) => setTimeout(resolve, left));
    }
  };

  const attempt = async (item: T, retried: boolean): Promise<void> => {
    await pause();
    try {
      await act(item);
    } catch (error) {
      if (retried || !(error instanceof ApiError) || error.status !== 429) throw error;
      resumeAt = Math.max(resumeAt, Date.now() + (error.retryAfter ?? DEFAULT_WAIT_S) * 1000);
      await attempt(item, true);
    }
  };

  const worker = async () => {
    for (;;) {
      await pause();
      const index = next++;
      if (index >= items.length) return;
      try {
        await attempt(items[index] as T, false);
        outcomes[index] = { ok: true };
      } catch (error) {
        outcomes[index] = { ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, worker));

  const result: BatchResult<T> = { done: [], failed: [] };
  items.forEach((item, index) => {
    const outcome = outcomes[index];
    if (outcome === undefined || outcome.ok) result.done.push(item);
    else result.failed.push({ item, error: outcome.error });
  });
  return result;
}
