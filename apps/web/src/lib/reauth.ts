// Aller-retour de reconnexion (max_age=0) : où revenir, et quelle création reprendre. Gardé dans le
// sessionStorage de l'onglet, jamais dans l'URL : un lien forgé ne déclenche aucune création.
const KEY = 'newgate.reauth';
/** Une reprise plus ancienne est oubliée (durée d'une « connexion récente » côté core). */
const RESUME_MS = 10 * 60_000;
const PATH = /^\/(?![/\\])[A-Za-z0-9/_-]*$/;

interface Pending {
  returnTo: string;
  appPasswordLabel?: string;
  at: number;
}

export function rememberReauth(
  storage: Storage,
  pending: { returnTo: string; appPasswordLabel?: string },
  now = Date.now(),
): void {
  storage.setItem(KEY, JSON.stringify({ ...pending, at: now }));
}

function read(storage: Storage): Pending | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { returnTo, appPasswordLabel, at } = value as Record<string, unknown>;
    if (typeof returnTo !== 'string' || typeof at !== 'number') return null;
    return {
      returnTo,
      at,
      ...(typeof appPasswordLabel === 'string' ? { appPasswordLabel } : {}),
    };
  } catch {
    return null;
  }
}

/** Chemin de retour après la connexion (un chemin de ce site seulement), sans effacer la reprise. */
export function takeReturnPath(storage: Storage): string | null {
  const pending = read(storage);
  if (pending === null) return null;
  if (pending.appPasswordLabel === undefined) storage.removeItem(KEY);
  else storage.setItem(KEY, JSON.stringify({ ...pending, returnTo: '' }));
  return PATH.test(pending.returnTo) ? pending.returnTo : null;
}

/** Libellé du mot de passe d'application à créer après la reconnexion, une seule fois. */
export function takeResumedLabel(storage: Storage, now = Date.now()): string | null {
  const pending = read(storage);
  storage.removeItem(KEY);
  // Seulement après le retour de Keycloak (takeReturnPath a effacé le chemin de retour).
  if (pending?.appPasswordLabel === undefined || pending.returnTo !== '') return null;
  return now - pending.at <= RESUME_MS ? pending.appPasswordLabel : null;
}
