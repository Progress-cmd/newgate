// Ce que toutes les routes du webmail partagent : l'utilisateur du jeton et ses droits d'usage, et la
// traduction des erreurs en problèmes RFC 9457.
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import {
  AccountConflictError,
  AccountDisabledError,
  MailboxFullError,
  MailNotAvailableError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import { ProblemError, requireAuth } from '@newgate/platform/http';
import type { FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import type { EmailContext } from '../application/context.ts';
import type { ImportContext } from '../application/imports.ts';
import {
  BusyError,
  ComposeFailedError,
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
  TextTooLongError,
  UploadBudgetError,
  UploadTooSlowError,
} from '../domain/errors.ts';
import type { Locale } from '../domain/views.ts';

const PROBLEMS: readonly (readonly [new (...args: never[]) => Error, number, string, string])[] = [
  [NotFoundError, 404, 'not-found', 'Ressource introuvable'],
  [InvalidCursorError, 400, 'invalid-cursor', 'Curseur invalide'],
  [ForbiddenSenderError, 403, 'forbidden-sender', 'Adresse d’expédition refusée'],
  [SendLimitReachedError, 429, 'send-limit-reached', 'Plafond d’envoi du jour atteint'],
  [MailboxFullError, 507, 'mailbox-full', 'Boîte pleine'],
  [MessageTooLargeError, 413, 'message-too-large', 'Message trop volumineux'],
  [BusyError, 429, 'rate-limited', 'Trop de messages demandés à la fois'],
  [TextTooLongError, 413, 'text-too-long', 'Texte trop long'],
  [SignatureTooLongError, 422, 'signature-too-long', 'Signature trop longue'],
  [NoRecipientError, 422, 'no-recipient', 'Aucun destinataire'],
  [RecipientsRefusedError, 422, 'recipients-refused', 'Aucun destinataire accepté'],
  [MailboxNotEmptiableError, 409, 'mailbox-not-emptiable', 'Ce dossier ne se vide pas'],
  [MailboxProtectedError, 409, 'mailbox-protected', 'Dossier standard'],
  [MailboxNameTakenError, 409, 'mailbox-name-taken', 'Un dossier porte déjà ce nom'],
  [MailboxLimitError, 409, 'mailbox-limit-reached', 'Nombre maximal de dossiers atteint'],
  [MailboxNotEmptyError, 409, 'mailbox-not-empty', 'Ce dossier n’est pas vide'],
  [NotDraftError, 409, 'draft-already-sent', 'Ce message n’est plus un brouillon'],
  [DraftBusyError, 409, 'draft-busy', 'Brouillon déjà en cours d’enregistrement ou d’envoi'],
  [MailNotAvailableError, 409, 'mail-not-available', 'Aucune adresse mail pour ce compte'],
  [AccountDisabledError, 403, 'account-disabled', 'Mail désactivé pour ce compte'],
  [AccountConflictError, 403, 'account-disabled', 'Mail désactivé pour ce compte'],
  [InvalidBatchError, 400, 'invalid-batch', 'Lot d’import invalide'],
  [ImportOpenError, 409, 'import-open', 'Un import est déjà ouvert'],
  [ImportClosedError, 409, 'import-closed', 'Cet import est terminé'],
  [ImportQuotaError, 409, 'import-quota-reached', 'Volume d’import atteint'],
  [
    InvitationNotAnswerableError,
    409,
    'invitation-not-answerable',
    'Pas de réponse possible à cette invitation',
  ],
  [ZodError, 400, 'bad-request', 'Requête invalide'],
];

function toProblem(error: unknown): unknown {
  if (
    error instanceof StalwartUnavailableError ||
    error instanceof StalwartResponseTooLargeError ||
    error instanceof ImportsBusyError ||
    error instanceof ComposeFailedError
  ) {
    return new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément indisponible',
      headers: { 'retry-after': '5' },
    });
  }
  if (error instanceof ImportSettlingError || error instanceof UploadBudgetError) {
    const settling = error instanceof ImportSettlingError;
    return new ProblemError({
      status: settling ? 503 : 429,
      slug: settling ? 'import-settling' : 'upload-limit-reached',
      title: settling ? 'Lot précédent encore incertain' : 'Trop d’envois dans l’heure',
      headers: { 'retry-after': settling ? '60' : '600' },
    });
  }
  if (error instanceof UploadTooSlowError) {
    // Le reste n'arrivera peut-être jamais : la connexion n'est pas gardée.
    return new ProblemError({
      status: 408,
      slug: 'upload-too-slow',
      title: 'Envoi trop lent',
      headers: { connection: 'close' },
    });
  }
  const found = PROBLEMS.find(([type]) => error instanceof type);
  if (found === undefined) return error;
  const [, status, slug, title] = found;
  return new ProblemError({ status, slug, title });
}

/** Première langue de l'interface citée par `Accept-Language`, sinon le français. */
function localeOf(request: FastifyRequest): Locale {
  const header = request.headers['accept-language'] ?? '';
  return /(?:^|,)\s*(fr|en)\b/i.exec(header)?.[1]?.toLowerCase() === 'en' ? 'en' : 'fr';
}

/** Exécute un cas d'usage pour l'utilisateur du jeton. */
export type EmailRunner = <R>(
  request: FastifyRequest,
  fn: (ctx: EmailContext & ImportContext) => Promise<R>,
) => Promise<R>;

export function emailRunner(deps: {
  identity: Pick<IdentityApi, 'ensureUser'>;
  tenancy: Pick<TenancyApi, 'getTenant' | 'getEntitlements'>;
}): EmailRunner {
  async function who(request: FastifyRequest): Promise<EmailContext & ImportContext> {
    const tenantId = parseTenantId(requireAuth(request).tenantId);
    const { user } = await resolveAccount(request, deps);
    const { mailMaxMessageMb, mailImportMb } = await deps.tenancy.getEntitlements(tenantId);
    return {
      tenantId,
      userId: user.userId,
      displayName: user.displayName,
      locale: localeOf(request),
      maxMessageBytes: mailMaxMessageMb * 2 ** 20,
      maxImportBytes: mailImportMb * 2 ** 20,
    };
  }

  return async (request, fn) => {
    const ctx = await who(request);
    try {
      return await fn(ctx);
    } catch (error) {
      throw toProblem(error);
    }
  };
}
