// Message traduit d'une erreur de l'API, choisi par son type RFC 9457 : jamais le texte brut du serveur.
import type { TFunction } from 'i18next';
import { ApiError } from './api.ts';

const KNOWN = [
  'tenant-not-provisioned',
  'member-limit-reached',
  'account-conflict',
  'account-disabled',
  'invalid-profile',
  'network',
  'unavailable',
] as const;

export function problemMessage(t: TFunction, error: unknown): string {
  const slug = error instanceof ApiError ? error.type.replace(/^\/problems\//, '') : '';
  return (KNOWN as readonly string[]).includes(slug)
    ? t(`problems.${slug}`)
    : t('problems.generic');
}
