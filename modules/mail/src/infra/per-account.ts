// Discipline des requêtes vers Stalwart, par compte, dans ce processus (une instance de core,
// D-51) : au plus `maxConcurrentRequests` en vol (4 en 1.2.4), et un seul approvisionnement à
// la fois, car des premières requêtes simultanées d'un compte neuf échouent en partie (fait 12).

export interface PerAccount {
  /** Exécute `task` dès qu'une place se libère pour ce compte (ordre d'arrivée). */
  run<T>(account: string, task: () => Promise<T>): Promise<T>;
  /** Les appels simultanés de même clé partagent une seule exécution de `task`. */
  once<T>(key: string, task: () => Promise<T>): Promise<T>;
  /** Comptes suivis (tâches en cours ou en attente) : zéro au repos. */
  size(): number;
}

export function createPerAccount(maxConcurrent: number): PerAccount {
  const slots = new Map<string, { active: number; waiting: (() => void)[] }>();
  const flights = new Map<string, Promise<unknown>>();

  async function acquire(account: string): Promise<void> {
    let slot = slots.get(account);
    if (slot === undefined) {
      slot = { active: 0, waiting: [] };
      slots.set(account, slot);
    }
    if (slot.active < maxConcurrent) {
      slot.active += 1;
      return;
    }
    // La place est transmise directement par release : active ne change pas.
    await new Promise<void>((resolve) => slot.waiting.push(resolve));
  }

  function release(account: string): void {
    const slot = slots.get(account);
    if (slot === undefined) return;
    const next = slot.waiting.shift();
    if (next !== undefined) {
      next();
      return;
    }
    slot.active -= 1;
    if (slot.active === 0) slots.delete(account);
  }

  return {
    async run(account, task) {
      await acquire(account);
      try {
        return await task();
      } finally {
        release(account);
      }
    },
    once<T>(key: string, task: () => Promise<T>): Promise<T> {
      const current = flights.get(key);
      if (current !== undefined) return current as Promise<T>;
      const flight = task().finally(() => flights.delete(key));
      flights.set(key, flight);
      return flight;
    },
    size: () => slots.size,
  };
}
