// Contrôle des signatures de Collabora, avec relecture de ses clés quand elles ont pu changer.
import type { OfficeDiscovery } from '../infra/office/discovery.ts';
import { type ProofInput, type ProofKeys, verifyProof } from '../infra/office/proof.ts';

/** Une relecture de la découverte au plus par minute, pour tout le processus, réussie ou non. */
const REREAD_MS = 60_000;

export interface ProofGuard {
  accepts(input: Omit<ProofInput, 'now'>): Promise<boolean>;
}

export function createProofGuard(deps: {
  discovery: Pick<OfficeDiscovery, 'proofKeys' | 'cachedProofKeys'>;
  onUnreadable?: (error: unknown) => void;
}): ProofGuard {
  const { discovery } = deps;
  let lastRead = -Infinity;
  let reading: Promise<ProofKeys | null> | null = null;

  async function read(): Promise<ProofKeys | null> {
    try {
      return await discovery.proofKeys({ refresh: true });
    } catch (error) {
      deps.onUnreadable?.(error);
      return null;
    }
  }

  /** Clés relues, ou null si la minute en cours a déjà eu sa relecture. */
  function reread(): Promise<ProofKeys | null> {
    // Les demandes arrivées pendant une relecture l'attendent.
    if (reading !== null) return reading;
    // Horloge monotone : un recul de l'heure ne bloque pas la relecture.
    if (performance.now() - lastRead < REREAD_MS) return Promise.resolve(null);
    lastRead = performance.now();
    reading = read().finally(() => {
      reading = null;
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
