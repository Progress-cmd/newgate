// Routes HTTP du webmail, montées sous /api/v1 par apps/core (D-76). Le compte vient du jeton ; un
// identifiant d'un autre compte donne 404, comme un identifiant inconnu.
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import {
  AccountConflictError,
  AccountDisabledError,
  MailNotAvailableError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import {
  type AnyFastifyInstance,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z, ZodError } from 'zod';
import type { EmailApi, EmailContext } from '../application/email.ts';
import { draftInput, messageId as id } from '../domain/compose.ts';
import {
  BusyError,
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
} from '../domain/errors.ts';
import { type Locale, MAILBOX_ROLES, MESSAGE_FILTERS } from '../domain/views.ts';

/** Écritures par utilisateur et par minute (D-51, contraintes globales du plan 2.2). */
export const EMAIL_WRITES_PER_MINUTE = 300;
/** Recherches par utilisateur et par minute : chacune peut parcourir toute la boîte. */
export const EMAIL_SEARCHES_PER_MINUTE = 120;
/** Corps JSON d'un brouillon : texte d'un million de caractères au plus, échappé. */
const DRAFT_BODY_LIMIT = 4 * 2 ** 20;

const PROBLEMS: readonly (readonly [new (...args: never[]) => Error, number, string, string])[] = [
  [NotFoundError, 404, 'not-found', 'Ressource introuvable'],
  [InvalidCursorError, 400, 'invalid-cursor', 'Curseur invalide'],
  [ForbiddenSenderError, 403, 'forbidden-sender', 'Adresse d’expédition refusée'],
  [SendLimitReachedError, 429, 'send-limit-reached', 'Plafond d’envoi du jour atteint'],
  [MessageTooLargeError, 413, 'message-too-large', 'Message trop volumineux'],
  [BusyError, 429, 'rate-limited', 'Trop de messages demandés à la fois'],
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
  [ZodError, 400, 'bad-request', 'Requête invalide'],
];

function toProblem(error: unknown): unknown {
  if (error instanceof StalwartUnavailableError || error instanceof StalwartResponseTooLargeError) {
    return new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément indisponible',
      headers: { 'retry-after': '5' },
    });
  }
  const found = PROBLEMS.find(([type]) => error instanceof type);
  if (found === undefined) return error;
  const [, status, slug, title] = found;
  return new ProblemError({ status, slug, title });
}

const address = z.object({ name: z.string().nullable(), email: z.string() });
const attachment = z.object({
  blobId: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number().int(),
});
const part = attachment.extend({
  inline: z.boolean(),
  /** Téléchargement depuis l'origine de contenu, 5 minutes. */
  url: z.string(),
  previewUrl: z.string().nullable(),
});
const mailbox = z.object({
  id: z.string(),
  role: z.enum(MAILBOX_ROLES).nullable(),
  name: z.string(),
  parentId: z.string().nullable(),
  total: z.number().int(),
  unread: z.number().int(),
});
/** Dossiers d'un même message, au plus : la limite de Stalwart (`maxMailboxesPerEmail`). */
const MAX_MESSAGE_MAILBOXES = 100;

/** Nom de dossier : ni commande, ni séparateur, ni caractère qui inverse la lecture (IMAP le montre aussi). */
const mailboxName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069/\\]*$/u)
  // Stalwart compte en octets.
  .refine((name) => Buffer.byteLength(name) <= 255);
const summary = z.object({
  id: z.string(),
  mailboxId: z.string(),
  mailboxIds: z.array(z.string()),
  from: z.array(address),
  to: z.array(address),
  subject: z.string(),
  preview: z.string(),
  receivedAt: z.string(),
  seen: z.boolean(),
  flagged: z.boolean(),
  answered: z.boolean(),
  draft: z.boolean(),
  hasAttachment: z.boolean(),
});
const message = z.object({
  id: z.string(),
  mailboxId: z.string(),
  mailboxIds: z.array(z.string()),
  from: z.array(address),
  senderVerified: z.boolean().nullable(),
  replyTo: z.array(address),
  to: z.array(address),
  cc: z.array(address),
  bcc: z.array(address),
  subject: z.string(),
  date: z.string(),
  receivedAt: z.string(),
  seen: z.boolean(),
  flagged: z.boolean(),
  answered: z.boolean(),
  draft: z.boolean(),
  text: z.string(),
  textTruncated: z.boolean(),
  hasHtml: z.boolean(),
  html: z.object({ url: z.string(), urlWithImages: z.string().nullable() }).nullable(),
  attachments: z.array(part),
});
const prepared = z.object({
  identityId: z.string().optional(),
  to: z.array(address),
  cc: z.array(address),
  bcc: z.array(address),
  subject: z.string(),
  text: z.string(),
  attachments: z.array(attachment),
  inReplyTo: z.string().optional(),
});

/** Fuseau connu d'Intl, pour la date citée dans une réponse. */
const timeZone = z
  .string()
  .max(64)
  .refine((name) => {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: name }) instanceof Intl.DateTimeFormat;
    } catch {
      return false;
    }
  })
  .default('UTC');

/** Première langue de l'interface citée par `Accept-Language`, sinon le français. */
function localeOf(request: FastifyRequest): Locale {
  const header = request.headers['accept-language'] ?? '';
  return /(?:^|,)\s*(fr|en)\b/i.exec(header)?.[1]?.toLowerCase() === 'en' ? 'en' : 'fr';
}

export function registerEmailRoutes(
  app: AnyFastifyInstance,
  deps: {
    email: EmailApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant' | 'getEntitlements'>;
  },
): void {
  const { email } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['email'];
  const writes = userRateLimit(app, { name: 'email-writes', perMinute: EMAIL_WRITES_PER_MINUTE });
  const searches = userRateLimit(app, {
    name: 'email-search',
    perMinute: EMAIL_SEARCHES_PER_MINUTE,
  });

  async function who(request: FastifyRequest): Promise<EmailContext> {
    const tenantId = parseTenantId(requireAuth(request).tenantId);
    const { user } = await resolveAccount(request, deps);
    const { mailMaxMessageMb } = await deps.tenancy.getEntitlements(tenantId);
    return {
      tenantId,
      userId: user.userId,
      displayName: user.displayName,
      locale: localeOf(request),
      maxMessageBytes: mailMaxMessageMb * 2 ** 20,
    };
  }

  async function run<R>(request: FastifyRequest, fn: (ctx: EmailContext) => Promise<R>) {
    const ctx = await who(request);
    try {
      return await fn(ctx);
    } catch (error) {
      throw toProblem(error);
    }
  }

  api.get(
    '/email/mailboxes',
    {
      schema: {
        tags,
        operationId: 'listMailboxes',
        summary: 'Dossiers : les six standards, puis ceux de l’utilisateur',
        response: { 200: z.object({ items: z.array(mailbox) }) },
      },
    },
    async (request) => ({ items: await run(request, (ctx) => email.listMailboxes(ctx)) }),
  );

  api.post(
    '/email/mailboxes',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'createMailbox',
        summary: 'Créer un dossier',
        body: z.object({ name: mailboxName }).strict(),
        response: { 201: mailbox },
      },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(await run(request, (ctx) => email.createMailbox(ctx, request.body.name))),
  );

  api.patch(
    '/email/mailboxes/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'renameMailbox',
        summary: 'Renommer un dossier de l’utilisateur',
        params: z.object({ id }),
        body: z.object({ name: mailboxName }).strict(),
      },
    },
    async (request, reply) => {
      await run(request, (ctx) => email.renameMailbox(ctx, request.params.id, request.body.name));
      return reply.status(204).send();
    },
  );

  api.delete(
    '/email/mailboxes/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'deleteMailbox',
        summary: 'Supprimer un dossier vide de l’utilisateur',
        params: z.object({ id }),
      },
    },
    async (request, reply) => {
      await run(request, (ctx) => email.deleteMailbox(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  api.delete(
    '/email/mailboxes/:id/messages',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'emptyMailbox',
        summary: 'Vider la Corbeille ou les Indésirables, définitivement',
        params: z.object({ id }),
      },
    },
    async (request, reply) => {
      await run(request, (ctx) => email.emptyMailbox(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  api.get(
    '/email/identities',
    {
      schema: {
        tags,
        operationId: 'listEmailIdentities',
        summary: 'Adresses d’expédition de l’utilisateur',
        response: {
          200: z.object({
            items: z.array(z.object({ id: z.string(), email: z.string(), name: z.string() })),
          }),
        },
      },
    },
    async (request) => ({ items: await run(request, (ctx) => email.listIdentities(ctx)) }),
  );

  api.get(
    '/email/messages',
    {
      preHandler: async function (request, reply) {
        if ((request.query as { q?: unknown }).q !== undefined) {
          await searches.call(this, request, reply);
        }
      },
      schema: {
        tags,
        operationId: 'listMessages',
        summary:
          'Messages du plus récent au plus ancien (50 par page) : un dossier, une recherche, ou les deux',
        querystring: z
          .object({
            mailbox: id.optional(),
            q: z
              .string()
              .trim()
              .min(1)
              .max(200)
              .regex(/^\P{Cc}*$/u)
              .optional(),
            filter: z.enum(MESSAGE_FILTERS).optional(),
            cursor: z.string().max(128).optional(),
          })
          .strict()
          .refine(({ mailbox, q }) => mailbox !== undefined || q !== undefined),
        response: { 200: z.object({ items: z.array(summary), next: z.string().nullable() }) },
      },
    },
    async (request) => {
      const { mailbox: mailboxId, q, filter, cursor } = request.query;
      return run(request, (ctx) =>
        email.listMessages(ctx, {
          ...(mailboxId === undefined ? {} : { mailboxId }),
          ...(q === undefined ? {} : { q }),
          ...(filter === undefined ? {} : { filter }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    },
  );

  api.get(
    '/email/messages/:id',
    {
      schema: {
        tags,
        operationId: 'getMessage',
        summary: 'Message : en-têtes, version texte et pièces jointes',
        params: z.object({ id }),
        response: { 200: message },
      },
    },
    async (request) => run(request, (ctx) => email.getMessage(ctx, request.params.id)),
  );

  api.patch(
    '/email/messages/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'updateMessage',
        summary: 'Marquer lu ou non lu, suivre, ranger dans un dossier',
        params: z.object({ id }),
        body: z
          .object({
            seen: z.boolean().optional(),
            flagged: z.boolean().optional(),
            mailboxId: id.optional().describe('Dossier où ranger le message'),
            from: id
              .optional()
              .describe(
                'Avec mailboxId : seul dossier quitté ; absent, le message les quitte tous. ' +
                  'La Corbeille et les Indésirables prennent toujours le message entier',
              ),
            mailboxIds: z
              .array(id)
              .min(1)
              .max(MAX_MESSAGE_MAILBOXES)
              .optional()
              .describe('Liste exacte de ses dossiers, à la place de mailboxId'),
          })
          .strict()
          .refine((changes) => Object.keys(changes).length > 0)
          .refine(({ from, mailboxId }) => from === undefined || mailboxId !== undefined)
          .refine(
            ({ mailboxId, mailboxIds }) => mailboxId === undefined || mailboxIds === undefined,
          ),
      },
    },
    async (request, reply) => {
      await run(request, (ctx) => email.updateMessage(ctx, request.params.id, request.body));
      return reply.status(204).send();
    },
  );

  api.delete(
    '/email/messages/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'deleteMessage',
        summary: 'Mettre à la Corbeille ; avec permanent=true, détruire un message qui y est déjà',
        params: z.object({ id }),
        querystring: z.object({ permanent: z.enum(['true', 'false']).default('false') }).strict(),
      },
    },
    async (request, reply) => {
      const permanent = request.query.permanent === 'true';
      await run(request, (ctx) => email.deleteMessage(ctx, request.params.id, { permanent }));
      return reply.status(204).send();
    },
  );

  api.post(
    '/email/messages/:id/reply',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'prepareReply',
        summary: 'Réponse préremplie, à enregistrer par POST /email/drafts',
        params: z.object({ id }),
        body: z.object({ all: z.boolean().default(false), timeZone }).strict(),
        response: { 200: prepared },
      },
    },
    async (request) =>
      run(request, (ctx) => email.prepareReply(ctx, request.params.id, request.body)),
  );

  api.post(
    '/email/messages/:id/forward',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'prepareForward',
        summary: 'Transfert prérempli, pièces jointes comprises',
        params: z.object({ id }),
        body: z.object({ timeZone }).strict(),
        response: { 200: prepared },
      },
    },
    async (request) =>
      run(request, (ctx) => email.prepareForward(ctx, request.params.id, request.body)),
  );

  api.post(
    '/email/drafts',
    {
      preHandler: writes,
      bodyLimit: DRAFT_BODY_LIMIT,
      schema: {
        tags,
        operationId: 'createDraft',
        summary: 'Enregistrer un brouillon',
        body: draftInput,
        response: { 201: message },
      },
    },
    async (request, reply) => {
      const created = await run(request, (ctx) => email.createDraft(ctx, request.body));
      return reply.status(201).send(created);
    },
  );

  api.put(
    '/email/drafts/:id',
    {
      preHandler: writes,
      bodyLimit: DRAFT_BODY_LIMIT,
      schema: {
        tags,
        operationId: 'updateDraft',
        summary: 'Remplacer un brouillon : il reçoit un nouvel identifiant',
        params: z.object({ id }),
        body: draftInput,
        response: { 200: message },
      },
    },
    async (request) =>
      run(request, (ctx) => email.updateDraft(ctx, request.params.id, request.body)),
  );

  api.post(
    '/email/drafts/:id/send',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'sendDraft',
        summary: 'Envoyer un brouillon ; rend les destinataires refusés',
        params: z.object({ id }),
        response: {
          200: z.object({
            refused: z.array(z.object({ email: z.string(), reason: z.enum(['unknown', 'limit']) })),
          }),
        },
      },
    },
    async (request) => run(request, (ctx) => email.sendDraft(ctx, request.params.id)),
  );

  // Seule route à corps binaire : l'analyseur n'existe que dans ce contexte (415 ailleurs). Ni nom
  // ni type de fichier ici : ils vont dans le corps du brouillon, jamais dans une URL.
  app.register((scope, _opts, done) => {
    scope.addContentTypeParser('application/octet-stream', (_request, payload, next) => {
      next(null, payload);
    });
    scope.withTypeProvider<ZodTypeProvider>().post(
      '/email/attachments',
      {
        preHandler: writes,
        schema: {
          tags,
          operationId: 'uploadAttachment',
          summary: 'Envoyer une pièce jointe (application/octet-stream), à citer dans un brouillon',
          response: { 201: z.object({ blobId: z.string() }) },
        },
      },
      async (request, reply) => {
        const body = request.body;
        if (!(body instanceof Readable)) {
          throw new ProblemError({
            status: 415,
            slug: 'unsupported-media-type',
            title: 'Type de contenu non pris en charge',
          });
        }
        const uploaded = await run(request, (ctx) => {
          if (Number(request.headers['content-length'] ?? 0) > ctx.maxMessageBytes) {
            throw new MessageTooLargeError();
          }
          return email.uploadAttachment(ctx, Readable.toWeb(body) as ReadableStream<Uint8Array>);
        });
        return reply.status(201).send(uploaded);
      },
    );
    done();
  });
}
