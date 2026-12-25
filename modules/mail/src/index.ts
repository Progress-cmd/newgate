// API publique du module mail (couche 4) : comptes Stalwart, jetons dérivés, client JMAP interne,
// informations DAV (D-57 à D-63, D-68, D-69). Seul module à parler à Stalwart.
import { join } from 'node:path';

export type { MailAddress, MailAddresses } from './application/addresses.ts';
export {
  createMailModule,
  listCreatedAddresses,
  reserveManagedAddresses,
  mailAccountStatus,
  APP_PASSWORD_PROFILES,
  type AppPasswordProfile,
  type MailClientSettings,
  MAIL_MODULE,
  type MailAccount,
  type MailApi,
  type AppPassword,
  type CreatedAppPassword,
  type MailContext,
  type MailIdentity,
  type MailSpace,
} from './application/mail.ts';
export type { Absence, AbsenceRequest } from './domain/absence.ts';
export type { MailRedirect, RedirectRequest } from './application/redirects.ts';
export { registerMailRoutes, type MailLimits } from './http/routes.ts';
export {
  CAPABILITIES,
  guardCalls,
  MAIL_SCOPES,
  MAX_CALLS,
  type MailScope,
  type MethodCall,
} from './domain/calls.ts';
export {
  AbsenceOverError,
  AccountConflictError,
  AccountDisabledError,
  AddressesClosedError,
  AddressLimitError,
  AddressRedirectedError,
  AddressUnavailableError,
  LastAddressError,
  AppPasswordLimitError,
  BlobTooLargeError,
  DuplicateCalendarError,
  ForbiddenCallError,
  MailboxFullError,
  MailNotAvailableError,
  NotFoundError,
  RedirectCodeError,
  RedirectDestinationError,
  refusedWrite,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from './domain/errors.ts';
export { createAddressDirectory, type MailboxSpace } from './infra/address-directory.ts';
export { mailRule } from './infra/redirect-rules.ts';
export { ACCOUNT_PROVISIONED, type AccountProvisioned } from './events.ts';
export { loadMailConfig, type MailConfig } from './config.ts';
export {
  type CalendarCollections,
  type CalendarProps,
  createCalendarCollections,
} from './infra/calendar-collections.ts';
export {
  createJmapClient,
  DEFAULT_TIMEOUT_MS,
  type JmapBlob,
  type JmapCallOptions,
  type JmapClient,
  MAX_RESPONSE_BYTES,
} from './infra/jmap-client.ts';
export {
  ADDRESS_SERVICE_ID,
  createTokenIssuer,
  STALWART_AUDIENCE,
  TOKEN_TTL_SECONDS,
  type TokenIssuer,
} from './infra/token-issuer.ts';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const MAIL_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
