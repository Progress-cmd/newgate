// Aller-retour de reconnexion (max_age=0) : où revenir, et quelle création reprendre. Gardé dans le
// sessionStorage de l'onglet, jamais dans l'URL : un lien forgé ne déclenche aucune création.
import { type AppPasswordProfile, appPasswordProfileSchema, type RedirectRequest } from './api.ts';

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
  /** Redirection à proposer de nouveau, remplie : elle ne repart jamais seule. */
  redirect?: RedirectRequest;
  at: number;
}

export function rememberReauth(
  storage: Storage,
  pending: Omit<Pending, 'at'>,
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

function parseRedirect(value: unknown): { redirect?: RedirectRequest } {
  if (typeof value !== 'object' || value === null) return {};
  const { address, destination, keepCopy } = value as Record<string, unknown>;
  if (typeof address !== 'string' || typeof destination !== 'string') return {};
  return { redirect: { address, destination, keepCopy: keepCopy !== false } };
}

function read(storage: Storage): Pending | null {
  try {
    const value: unknown = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return null;
    const { returnTo, appPassword, redirect, at } = value as Record<string, unknown>;
    if (typeof returnTo !== 'string' || typeof at !== 'number') return null;
    return {
      returnTo,
      at,
      ...parseAppPassword(appPassword),
      ...parseRedirect(redirect),
    };
  } catch {
    return null;
  }
}

/** Chemin de retour après la connexion (un chemin de ce site seulement), sans effacer la reprise. */
export function takeReturnPath(storage: Storage): string | null {
  const pending = read(storage);
  if (pending === null) return null;
  if (pending.appPassword === undefined && pending.redirect === undefined) storage.removeItem(KEY);
  else storage.setItem(KEY, JSON.stringify({ ...pending, returnTo: '' }));
  return PATH.test(pending.returnTo) ? pending.returnTo : null;
}

/** Reprise d'un genre donné, une seule fois ; ce qui attend pour une autre page reste en place. */
function takeResumed<K extends 'appPassword' | 'redirect'>(
  storage: Storage,
  kind: K,
  now: number,
): NonNullable<Pending[K]> | null {
  const pending = read(storage);
  const wanted = pending?.[kind];
  if (pending !== null && wanted === undefined) return null;
  storage.removeItem(KEY);
  // Seulement après le retour de Keycloak (takeReturnPath a effacé le chemin de retour).
  if (pending === null || wanted === undefined || pending.returnTo !== '') return null;
  return now - pending.at <= RESUME_MS ? wanted : null;
}

/** Mot de passe d'application à créer après la reconnexion, une seule fois. */
export const takeResumedPassword = (storage: Storage, now = Date.now()) =>
  takeResumed(storage, 'appPassword', now);

/** Redirection à proposer de nouveau après la reconnexion, une seule fois. */
export const takeResumedRedirect = (storage: Storage, now = Date.now()) =>
  takeResumed(storage, 'redirect', now);
