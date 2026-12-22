// Lectures de `GET /d`, par la page (image) comme par pdf.js (entière et par plages), qui appellent `fetch`.
// Plusieurs PDF ouverts derrière une même adresse dépassent les bornes du serveur (429, 503) : la demande est
// rejouée un nombre borné de fois avant d'abandonner.
import type { ErrorCode } from './messages.ts';

export const MAX_RETRIES = 4;
const DEFAULT_DELAY_SECONDS = 1;
// La fenêtre du limiteur par adresse est d'une minute : un `Retry-After` légitime ne la dépasse pas. Borner
// plus bas ferait rejouer des demandes sûrement refusées ; au-delà, on abandonne tout de suite.
const MAX_DELAY_SECONDS = 60;
/** Part de hasard ajoutée au délai, pour disperser des pages refusées ensemble. */
const JITTER = 0.25;

export type Failure = Exclude<ErrorCode, 'password'>;

function wait(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Lecture abandonnée', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

/** `Retry-After` en secondes, une seconde s'il manque. */
function askedDelay(response: Response | null): number {
  const asked = Number(response?.headers.get('retry-after') ?? DEFAULT_DELAY_SECONDS);
  return Number.isFinite(asked) ? Math.max(asked, 1) : DEFAULT_DELAY_SECONDS;
}

export function contentFetch(opts: {
  fetch: typeof fetch;
  onFailure: (failure: Failure) => void;
}): typeof fetch {
  // Appelée seule : le `fetch` du navigateur refuse tout autre `this` (« Illegal invocation »).
  const { fetch: inner } = opts;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.pathname !== '/d') return inner(input, init);
    for (let retries = 0; ; retries += 1) {
      let response: Response | null = null;
      try {
        response = await inner(input, init);
      } catch (error) {
        if (init?.signal?.aborted === true) throw error;
        // Le limiteur par adresse peut répondre sans CORS à la requête préalable : une erreur réseau.
        if (retries >= MAX_RETRIES) {
          opts.onFailure('load');
          throw error;
        }
      }
      const seconds = askedDelay(response);
      if (response !== null) {
        if (response.ok) return response;
        const busy = response.status === 429 || response.status === 503;
        if (!busy || retries >= MAX_RETRIES || seconds > MAX_DELAY_SECONDS) {
          opts.onFailure(response.status === 404 ? 'expired' : 'load');
          return response;
        }
      }
      await wait(seconds * 1000 * (1 + Math.random() * JITTER), init?.signal);
    }
  };
}
