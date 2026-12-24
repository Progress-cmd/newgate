// Stalwart refuse une écriture quand une autre vient de passer sur le même message (`forbidden`,
// « Another process modified this message, please try again ») : rien n'est appliqué, il suffit de
// recommencer. Le cas est courant : ouvrir un message le marque lu, et on le supprime aussitôt.
import { setTimeout } from 'node:timers/promises';
import { StalwartUnavailableError } from '@newgate/module-mail';
import type { SetError } from './email-jmap.ts';

const DELAYS_MS = [20, 50, 120, 250, 500];

export class ConflictError extends StalwartUnavailableError {
  constructor() {
    super('modification simultanée');
    this.name = 'ConflictError';
  }
}

/** Erreur d'un refus : à recommencer (`forbidden`) ou non. */
export const refusedError = ({ type }: SetError): StalwartUnavailableError =>
  type === 'forbidden' ? new ConflictError() : new StalwartUnavailableError(`refus ${type}`);

/** Recommence `attempt` tant qu'il lève ConflictError, quelques fois ; `again` dès le deuxième essai. */
export async function settled<T>(attempt: (again: boolean) => Promise<T>): Promise<T> {
  for (const [tries, delay] of DELAYS_MS.entries()) {
    try {
      return await attempt(tries > 0);
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      // Décalées au hasard : deux écritures qui se gênent ne reviennent pas ensemble.
      await setTimeout(delay * (0.5 + Math.random()));
    }
  }
  return attempt(true);
}
