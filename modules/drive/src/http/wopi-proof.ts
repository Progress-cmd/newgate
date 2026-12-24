// Contrôle des signatures de Collabora, avec relecture de ses clés quand elles ont pu changer.
import type { OfficeDiscovery } from '../infra/office/discovery.ts';
import { type ProofInput, type ProofKeys, verifyProof } from '../infra/office/proof.ts';

/** Une relecture de la découverte au plus par minute, pour tout le processus. */
const REREAD_MS = 60_000;
/** Après un échec : l'éditeur redémarre peut-être, et toutes ses demandes sont refusées en attendant. */
const RETRY_MS = 5_000;

export interface ProofGuard {
  accepts(input: Omit<ProofInput, 'now'>): Promise<boolean>;
}

export function createProofGuard(deps: {
  discovery: Pick<OfficeDiscovery, 'proofKeys' | 'cachedProofKeys'>;
  onUnreadable?: (error: unknown) => void;
}): ProofGuard {
  const { discovery } = deps;
  let nextRead = -Infinity;
  let reading: Promise<ProofKeys | null> | null = null;

  async function read(): Promise<ProofKeys | null> {
    try {
      return await discovery.proofKeys({ refresh: true });
    } catch (error) {
      deps.onUnreadable?.(error);
      return null;
    }
  }

  /** Clés relues, ou null si la dernière relecture est trop récente. */
  function reread(): Promise<ProofKeys | null> {
    // Les demandes arrivées pendant une relecture l'attendent.
    if (reading !== null) return reading;
    // Horloge monotone : un recul de l'heure ne bloque pas la relecture.
    const startedAt = performance.now();
    if (startedAt < nextRead) return Promise.resolve(null);
    reading = read().then((keys) => {
      nextRead = startedAt + (keys === null ? RETRY_MS : REREAD_MS);
      reading = null;
      return keys;
    });
    return reading;
  }

  return {
    async accepts(input) {
      const valid = (keys: ProofKeys | null) =>
        keys !== null && verifyProof(keys, { ...input, now: new Date() });
      return valid(discovery.cachedProofKeys()) || valid(await reread());
    },
  };
}
