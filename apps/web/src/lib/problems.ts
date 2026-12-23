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
  'not-found',
  'invalid-name',
  'name-taken',
  'file-in-use',
  'not-editable',
  'file-infected',
  'file-unscannable',
  'scan-pending',
  'not-releasable',
  'preview-unavailable',
  'favorite-limit',
  'move-cycle',
  'depth-limit',
  'file-too-large',
  'archive-too-large',
  'archive-in-progress',
  'quota-exceeded',
  'upload-size-mismatch',
  'upload-not-pending',
  'too-many-uploads',
  'rate-limited',
  'too-many-transfers',
  'transfer-too-slow',
  'end-before-start',
  'nonexistent-local-time',
  'invalid-time-zone',
  'read-only-recurrence',
  'too-many-calendars',
  'duplicate-calendar',
  'invalid-window',
  'import-too-large',
  'malformed-file',
  'unsupported-media-type',
  'app-password-limit',
  'mail-not-available',
  'forbidden-sender',
  'send-limit-reached',
  'message-too-large',
  'no-recipient',
  'recipients-refused',
  'draft-busy',
  'draft-already-sent',
  'mailbox-protected',
  'mailbox-name-taken',
  'mailbox-not-empty',
  'mailbox-limit-reached',
] as const;

export function problemMessage(t: TFunction, error: unknown): string {
  const slug = error instanceof ApiError ? error.type.replace(/^\/problems\//, '') : '';
  return (KNOWN as readonly string[]).includes(slug)
    ? t(`problems.${slug}`)
    : t('problems.generic');
}
