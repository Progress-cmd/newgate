// Aller-retour de reconnexion (max_age=0) : où revenir, et quelle création reprendre. Gardé dans le
// sessionStorage de l'onglet, jamais dans l'URL : un lien forgé ne déclenche aucune création.
import { type AppPasswordProfile, appPasswordProfileSchema } from './api.ts';

const KEY = 'newgate.reauth';
/** Une reprise plus ancienne est oubliée (durée d'une « connexion récente » côté core). */
const RESUME_MS = 10 * 60_000;
const PATH = /^\/(?![/\\])[A-Za-z0-9/_-]*$/;

/** Mot de passe d'application dont la création reprendra après la reconnexion. */
export interface PendingAppPassword {
  label: string;
  profile: AppPasswordProfile;
}

interface Pending {
  returnTo: string;
  appPassword?: PendingAppPassword;
  at: number;
}

export function rememberReauth(
  storage: Storage,
  pending: { returnTo: string; appPassword?: PendingAppPassword },
  now = Date.now(),
): void {
  storage.setItem(KEY, JSON.stringify({ ...pending, at: now }));
}

function parseAppPassword(value: unknown): { appPassword?: PendingAppPassword } {
  if (typeof value !== 'object' || value === null) return {};
  const { label, profile } = value as Record<string, unknown>;
  const parsed = appPasswordProfileSchema.safeParse(profile);
  if (typeof label !== 'string' || !parsed.success) return {};
  return { appPassword: { label, profile: parsed.data } };
}

function read(storage: Storage): Pending | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { returnTo, appPassword, at } = value as Record<string, unknown>;
    if (typeof returnTo !== 'string' || typeof at !== 'number') return null;
    return {
      returnTo,
      at,
      ...parseAppPassword(appPassword),
    };
  } catch {
    return null;
  }
}

/** Chemin de retour après la connexion (un chemin de ce site seulement), sans effacer la reprise. */
export function takeReturnPath(storage: Storage): string | null {
  const pending = read(storage);
  if (pending === null) return null;
  if (pending.appPassword === undefined) storage.removeItem(KEY);
  else storage.setItem(KEY, JSON.stringify({ ...pending, returnTo: '' }));
  return PATH.test(pending.returnTo) ? pending.returnTo : null;
}

/** Mot de passe d'application à créer après la reconnexion, une seule fois. */
export function takeResumedPassword(storage: Storage, now = Date.now()): PendingAppPassword | null {
  const pending = read(storage);
  storage.removeItem(KEY);
  // Seulement après le retour de Keycloak (takeReturnPath a effacé le chemin de retour).
  if (pending?.appPassword === undefined || pending.returnTo !== '') return null;
  return now - pending.at <= RESUME_MS ? pending.appPassword : null;
}
