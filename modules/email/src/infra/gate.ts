// Lecture des messages reçus : quelques-unes à la fois, une par utilisateur. Un message peut peser
// des dizaines de Mio une fois ouvert ; sans cette borne, un seul compte épuiserait la mémoire de
// core ou ferait attendre tous les autres.
import { BusyError } from '../domain/errors.ts';

export interface Gate {
  /** Lance la tâche à son tour, ou lève BusyError si cet utilisateur en attend déjà trop. */
  run<T>(user: string, task: () => Promise<T>): Promise<T>;
}

export function createGate(opts: { slots: number; perUser: number }): Gate {
  /** Tâches en cours ou en attente, par utilisateur. */
  const counts = new Map<string, number>();
  const running = new Set<string>();
  const waiting: { user: string; start: () => void }[] = [];

  /** Au plus ancien dont l'utilisateur n'a rien en cours. */
  function next(): void {
    while (running.size < opts.slots) {
      const index = waiting.findIndex(({ user }) => !running.has(user));
      const [entry] = index === -1 ? [] : waiting.splice(index, 1);
      if (entry === undefined) return;
      running.add(entry.user);
      entry.start();
    }
  }

  return {
    async run(user, task) {
      const count = counts.get(user) ?? 0;
      if (count >= opts.perUser) throw new BusyError();
      counts.set(user, count + 1);
      await new Promise<void>((start) => {
        waiting.push({ user, start });
        next();
      });
      try {
        return await task();
      } finally {
        running.delete(user);
        const left = (counts.get(user) ?? 1) - 1;
        if (left === 0) counts.delete(user);
        else counts.set(user, left);
        next();
      }
    },
  };
}
