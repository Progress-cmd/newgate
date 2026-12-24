// Octets envoyés par personne sur une heure glissante. Stalwart a sa propre borne (plan, `uploadQuota`),
// au-dessus de celle-ci : c'est core qui dit « trop », avec une réponse que l'interface comprend.
import { UploadBudgetError } from '../domain/errors.ts';

const HOUR_MS = 60 * 60_000;
/** Une entrée par minute au plus, et personne n'est gardé au-delà d'une heure sans envoi. */
const SLOT_MS = 60_000;

export interface ByteBudget {
  /** Compte ces octets, ou lève UploadBudgetError sans rien compter. */
  take(user: string, bytes: number): void;
}

export function createByteBudget(perHour: number, now: () => number = Date.now): ByteBudget {
  const spent = new Map<string, { at: number; bytes: number }[]>();
  return {
    take(user, bytes) {
      const limit = now() - HOUR_MS;
      for (const [key, slots] of spent) {
        if ((slots.at(-1)?.at ?? 0) <= limit) spent.delete(key);
      }
      const slots = (spent.get(user) ?? []).filter(({ at }) => at > limit);
      const used = slots.reduce((sum, slot) => sum + slot.bytes, 0);
      if (used + bytes > perHour) throw new UploadBudgetError();
      const last = slots.at(-1);
      if (last !== undefined && now() - last.at < SLOT_MS) last.bytes += bytes;
      else slots.push({ at: now(), bytes });
      spent.set(user, slots);
    },
  };
}
