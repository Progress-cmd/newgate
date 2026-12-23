// Ce qui attend encore d'être envoyé quand la session va se fermer : une suppression que l'on pouvait défaire
// partirait sinon sans jeton, et serait perdue sans rien dire.
const waiting = new Set<() => Promise<unknown>>();

/** Attente au plus : un serveur qui ne répond pas n'empêche pas de se déconnecter. */
const LIMIT_MS = 5000;

/** Inscrit un envoi à faire avant de partir ; rend de quoi le retirer. */
export function beforeLeaving(send: () => Promise<unknown>): () => void {
  waiting.add(send);
  return () => {
    waiting.delete(send);
  };
}

export async function sendBeforeLeaving(limitMs = LIMIT_MS): Promise<void> {
  if (waiting.size === 0) return;
  await Promise.race([
    Promise.allSettled([...waiting].map((send) => send())),
    new Promise((resolve) => setTimeout(resolve, limitMs)),
  ]);
}
