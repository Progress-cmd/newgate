// API publique du module email (couche 5) : webmail sur Stalwart, par le module mail (D-76).
// Aucune table : Stalwart est la source de vérité.
export {
  createEmailModule,
  EMAIL_MODULE,
  type EmailApi,
  type EmailContext,
  type MessageView,
  PAGE_SIZE,
  type RefusedRecipient,
  type ServedAttachment,
  type ServedHtml,
} from './application/email.ts';
export { draftInput, type DraftInput, type PreparedDraft } from './domain/compose.ts';
export {
  DraftBusyError,
  ForbiddenSenderError,
  InvalidCursorError,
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
} from './domain/errors.ts';
export { redactContentTicket, registerEmailContentRoutes } from './http/content-routes.ts';
export { type EmailConfig, loadEmailConfig } from './config.ts';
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
