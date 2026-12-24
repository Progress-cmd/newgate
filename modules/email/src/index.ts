// API publique du module email (couche 5) : webmail sur Stalwart, par le module mail (D-76).
// Stalwart est la source de vérité des messages ; seules tables : l'avancement des imports (D-106) et
// les signatures (D-107).
import { join } from 'node:path';

/** Dossier des migrations SQL du module (provisioning et migration : outils et tests). */
export const EMAIL_MIGRATIONS_DIR = join(import.meta.dirname, 'migrations');
export {
  createEmailImports,
  fingerprintOf,
  IMPORT_BYTES_PER_HOUR,
  type ImportContext,
  type ImportsApi,
  type ImportView,
} from './application/imports.ts';
export {
  type ImportOutcome,
  type ImportState,
  MAX_BATCH_BYTES,
  MAX_BATCH_MESSAGES,
} from './domain/import.ts';
export {
  createEmailModule,
  EMAIL_MODULE,
  type EmailApi,
  type MessageView,
  PAGE_SIZE,
  type RefusedRecipient,
  type ServedAttachment,
  type ServedHtml,
} from './application/email.ts';
export { type EmailContext } from './application/context.ts';
export { type InvitationsApi, type ReceivedInvitation } from './application/invitations.ts';
export { type InvitationAnswer } from './domain/invitation.ts';
export {
  createEmailSignatures,
  MAX_SIGNATURE_LENGTH,
  MAX_SIGNATURE_LINES,
  type Signature,
  type SignaturesApi,
} from './application/signatures.ts';
export {
  draftInput,
  type DraftInput,
  type PreparedDraft,
  type SavedDraft,
} from './domain/compose.ts';
export {
  ComposeFailedError,
  TextTooLongError,
  DraftBusyError,
  ForbiddenSenderError,
  ImportClosedError,
  ImportOpenError,
  ImportQuotaError,
  ImportsBusyError,
  ImportSettlingError,
  InvalidBatchError,
  InvalidCursorError,
  InvitationNotAnswerableError,
  MailboxLimitError,
  MailboxNameTakenError,
  MailboxNotEmptiableError,
  MailboxNotEmptyError,
  MailboxProtectedError,
  MessageTooLargeError,
  NoRecipientError,
  NotDraftError,
  RecipientsRefusedError,
  SendLimitReachedError,
  SignatureTooLongError,
  UploadBudgetError,
  UploadTooSlowError,
} from './domain/errors.ts';
export { redactContentTicket, registerEmailContentRoutes } from './http/content-routes.ts';
export { type EmailConfig, loadEmailConfig } from './config.ts';
export { IMPORT_BATCHES_PER_MINUTE } from './http/import-routes.ts';
export {
  EMAIL_SEARCHES_PER_MINUTE,
  EMAIL_WRITES_PER_MINUTE,
  registerEmailRoutes,
} from './http/routes.ts';
export type {
  Address,
  Attachment,
  Locale,
  Mailbox,
  MailboxRole,
  Message,
  MessageFilter,
  MessageSummary,
} from './domain/views.ts';
