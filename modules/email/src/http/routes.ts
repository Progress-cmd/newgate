// Routes HTTP du webmail, montées sous /api/v1 par apps/core (D-76). Le compte vient du jeton ; un
// identifiant d'un autre compte donne 404, comme un identifiant inconnu.
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import type { IdentityApi } from '@newgate/module-identity';
import type { TenancyApi } from '@newgate/module-tenancy';
import { type AnyFastifyInstance, ProblemError, userRateLimit } from '@newgate/platform/http';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { EmailApi } from '../application/email.ts';
import type { ImportsApi } from '../application/imports.ts';
import type { SignaturesApi } from '../application/signatures.ts';
import { draftInput, messageId as id } from '../domain/compose.ts';
import { ANSWERS } from '../domain/invitation.ts';
import { MessageTooLargeError } from '../domain/errors.ts';
import { MAILBOX_ROLES, MESSAGE_FILTERS } from '../domain/views.ts';
import { emailRunner } from './context.ts';
import { registerImportRoutes } from './import-routes.ts';

/** Écritures par utilisateur et par minute (D-51, contraintes globales du plan 2.2). */
export const EMAIL_WRITES_PER_MINUTE = 300;
/** Recherches par utilisateur et par minute : chacune peut parcourir toute la boîte. */
export const EMAIL_SEARCHES_PER_MINUTE = 120;
/** Corps JSON d'un brouillon : texte d'un million de caractères au plus, échappé. */
const DRAFT_BODY_LIMIT = 4 * 2 ** 20;

/** Texte cherché : un caractère de commande ne va jamais dans une requête. */
const searched = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^\P{Cc}*$/u);
/** Un instant, ramené en UTC et à la seconde : la seule date que JMAP lit (RFC 8620 §1.4). */
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine((at) => at.getUTCFullYear() >= 1 && at.getUTCFullYear() <= 9999)
  .transform((at) => `${at.toISOString().slice(0, 19)}Z`);
const markFilter = z.enum(MESSAGE_FILTERS);
/** Un critère au moins, le dossier et la page mis à part. */
const isSearch = (wanted: Record<string, unknown>) =>
  Object.entries(wanted).some(([key, value]) => key !== 'cursor' && value !== undefined);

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
const conversation = z.object({
  id: z.string(),
  count: z.number().int(),
  more: z.boolean(),
  people: z.array(address.extend({ me: z.boolean() })),
  hasAttachment: z.boolean(),
  members: z.array(
    summary.pick({ id: true, mailboxIds: true, seen: true, flagged: true, draft: true }),
  ),
});
const listed = summary.extend({
  conversation: conversation
    .optional()
    .describe('Avec grouped : l’échange que la ligne représente, par son dernier message'),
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

const savedDraft = prepared.extend({
  from: z.string().nullable(),
  html: z.string().nullable().describe('Texte mis en forme, réduit à ce que garde l’éditeur'),
  simplified: z.boolean().describe('Écrit ailleurs avec une mise en forme plus riche'),
});
const signature = z.object({ email: z.string(), html: z.string().nullable() });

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

export function registerEmailRoutes(
  app: AnyFastifyInstance,
  deps: {
    email: EmailApi;
    imports: ImportsApi;
    signatures: SignaturesApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant' | 'getEntitlements'>;
  },
): void {
  const { email, signatures } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['email'];
  const writes = userRateLimit(app, { name: 'email-writes', perMinute: EMAIL_WRITES_PER_MINUTE });
  const searches = userRateLimit(app, {
    name: 'email-search',
    perMinute: EMAIL_SEARCHES_PER_MINUTE,
  });

  const run = emailRunner(deps);
  registerImportRoutes(app, { imports: deps.imports, run });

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
        body: z
          .object({
            name: mailboxName,
            parentId: id.optional().describe('Dossier qui le contient'),
          })
          .strict(),
        response: { 201: mailbox },
      },
    },
    async (request, reply) =>
      reply
        .status(201)
        .send(
          await run(request, (ctx) =>
            email.createMailbox(ctx, request.body.name, request.body.parentId),
          ),
        ),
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
        // Lire un dossier, même filtré par une marque ou une date, ne parcourt pas l'index du texte.
        const { q, from, to, mailbox } = request.query as Record<string, unknown>;
        if ([q, from, to].some((text) => text !== undefined) || mailbox === undefined) {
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
            q: searched.optional(),
            from: searched
              .optional()
              .describe('Expéditeur : nom, adresse ou domaine, en mots entiers'),
            to: searched.optional().describe('Destinataire, en copie ou en copie cachée compris'),
            since: instant.optional().describe('Reçu à cet instant ou après'),
            before: instant.optional().describe('Reçu avant cet instant'),
            filter: z
              .union([markFilter, z.array(markFilter).max(MESSAGE_FILTERS.length)])
              .transform((value) => [value].flat())
              .optional()
              .describe('Plusieurs fois : ils se cumulent'),
            grouped: z
              .literal('true')
              .optional()
              .describe(
                'Une ligne par échange, pour un dossier entier ; ' +
                  'la Corbeille, les Indésirables et les Brouillons restent par message',
              ),
            cursor: z.string().max(128).optional(),
          })
          .strict()
          .refine(({ mailbox, ...wanted }) => mailbox !== undefined || isSearch(wanted))
          .refine(
            ({ grouped, mailbox, ...wanted }) =>
              grouped === undefined || (mailbox !== undefined && !isSearch(wanted)),
          ),
        response: { 200: z.object({ items: z.array(listed), next: z.string().nullable() }) },
      },
    },
    async (request) => {
      const { mailbox: mailboxId, cursor, grouped, filter: filters, ...wanted } = request.query;
      return run(request, (ctx) =>
        email.listMessages(ctx, {
          ...wanted,
          filters,
          ...(mailboxId === undefined ? {} : { mailboxId }),
          ...(cursor === undefined ? {} : { cursor }),
          grouped: grouped !== undefined,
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

  api.get(
    '/email/messages/:id/conversation',
    {
      schema: {
        tags,
        operationId: 'getConversation',
        summary:
          'Échange d’un message, du plus ancien au plus récent (100 au plus), sans la corbeille ni les indésirables',
        params: z.object({ id }),
        querystring: z
          .object({
            mailbox: id.optional().describe('Dossier regardé : ses messages sont tous rendus'),
            before: id.optional().describe('Repère « older » : les messages d’avant'),
          })
          .strict(),
        response: {
          200: z.object({
            items: z.array(
              summary.extend({ sent: z.boolean(), senderVerified: z.boolean().nullable() }),
            ),
            older: z.string().nullable(),
          }),
        },
      },
    },
    async (request) =>
      run(request, (ctx) =>
        email.getConversation(ctx, request.params.id, {
          ...(request.query.mailbox === undefined ? {} : { mailboxId: request.query.mailbox }),
          ...(request.query.before === undefined ? {} : { before: request.query.before }),
        }),
      ),
  );

  api.get(
    '/email/messages/:id/invitation',
    {
      schema: {
        tags,
        operationId: 'getInvitation',
        summary: 'Invitation portée par un message, ou null (jamais dans les Indésirables)',
        params: z.object({ id }),
        response: {
          200: z.object({
            invitation: z
              .object({
                ics: z.string().describe('Fichier à faire lire par l’agenda'),
                organizer: address.nullable(),
                answerAs: z.string().nullable().describe('Adresse invitée ; null : pas de réponse'),
                answer: z.enum(ANSWERS).nullable().describe('Dernière réponse envoyée'),
              })
              .nullable(),
          }),
        },
      },
    },
    async (request) => ({
      invitation: await run(request, (ctx) => email.getInvitation(ctx, request.params.id)),
    }),
  );

  api.post(
    '/email/messages/:id/invitation/answer',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'answerInvitation',
        summary: 'Répondre à l’organisateur ; la même réponse ne part pas deux fois de suite',
        params: z.object({ id }),
        body: z.object({ answer: z.enum(ANSWERS) }).strict(),
      },
    },
    async (request, reply) => {
      await run(request, (ctx) =>
        email.answerInvitation(ctx, request.params.id, request.body.answer),
      );
      return reply.status(204).send();
    },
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

  api.get(
    '/email/drafts/:id',
    {
      schema: {
        tags,
        operationId: 'getDraft',
        summary: 'Brouillon à reprendre dans l’éditeur',
        params: z.object({ id }),
        response: { 200: savedDraft },
      },
    },
    async (request) => run(request, (ctx) => email.getDraft(ctx, request.params.id)),
  );

  api.get(
    '/email/signatures',
    {
      schema: {
        tags,
        operationId: 'listSignatures',
        summary: 'Signature de chaque adresse',
        response: { 200: z.object({ items: z.array(signature) }) },
      },
    },
    async (request) => ({ items: await run(request, (ctx) => signatures.list(ctx)) }),
  );

  api.put(
    '/email/signatures',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'saveSignature',
        // L'adresse est dans le corps : les chemins vont dans les journaux.
        summary: 'Remplacer la signature d’une adresse ; un contenu vide la retire',
        body: z
          .object({ email: z.string().min(3).max(320), html: z.string().max(100_000) })
          .strict(),
        response: { 200: signature },
      },
    },
    async (request) => run(request, (ctx) => signatures.save(ctx, request.body)),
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
          // Sans taille annoncée, le plus gros message possible est compté.
          const size = Number(request.headers['content-length'] ?? ctx.maxMessageBytes);
          if (size > ctx.maxMessageBytes) throw new MessageTooLargeError();
          return email.uploadAttachment(
            ctx,
            Readable.toWeb(body) as ReadableStream<Uint8Array>,
            size,
          );
        });
        return reply.status(201).send(uploaded);
      },
    );
    done();
  });
}
