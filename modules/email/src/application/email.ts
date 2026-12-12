// Cas d'usage du webmail (D-76) : façade REST sur Stalwart, sans table ni cache. L'en-tête `From`
// vient toujours d'une identité du compte ; un objet d'un autre compte est introuvable.
import { randomUUID } from 'node:crypto';
import {
  BlobTooLargeError,
  type MailApi,
  type MailContext,
  type MailIdentity,
  MailNotAvailableError,
  NotFoundError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import {
  type DraftInput,
  draftInput,
  forwardOf,
  messageId,
  type ParentMessage,
  type PreparedDraft,
  replyOf,
  type ThreadHeaders,
  threadOf,
} from '../domain/compose.ts';
import {
  DraftBusyError,
  ForbiddenSenderError,
  InvalidCursorError,
  MailboxNotEmptiableError,
  MessageTooLargeError,
  NoRecipientError,
  RecipientsRefusedError,
  SendLimitReachedError,
} from '../domain/errors.ts';
import {
  type JmapEmail,
  type JmapMailbox,
  type Locale,
  type Mailbox,
  type MailboxRole,
  type Message,
  type MessageSummary,
  toMailboxes,
  toMessage,
  toSummary,
} from '../domain/views.ts';
import { type Args, createEmailGateway, refusal, succeeded } from '../infra/email-jmap.ts';

export const EMAIL_MODULE = 'email';
/** Messages par page de la liste. */
export const PAGE_SIZE = 50;
/** Texte lu au plus par message. */
const MAX_TEXT_BYTES = 2 ** 20;
/** Objets par appel `/set` de Stalwart. */
const SET_CHUNK = 500;
/** Délai d'un envoi de pièce jointe, au débit du client. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** Enregistrement et envoi d'un message qui peut peser 50 Mio. */
const WRITE_OPTIONS = { timeoutMs: 30_000 };
/** Au-delà, un brouillon est récrit avant l'envoi : sa date est celle de son enregistrement. */
const STALE_DRAFT_MS = 60_000;

/** Utilisateur authentifié, et ce que la façade doit savoir de lui. */
export interface EmailContext extends MailContext {
  /** Nom affiché dans `From`. */
  displayName: string;
  locale: Locale;
  /** Droit d'usage `mailMaxMessageMb`, en octets. */
  maxMessageBytes: number;
}

export interface RefusedRecipient {
  email: string;
  /** `unknown` : adresse refusée ; `limit` : plafond d'envoi atteint. */
  reason: 'unknown' | 'limit';
}

export interface EmailApi {
  listMailboxes(ctx: EmailContext): Promise<Mailbox[]>;
  /** Détruit le contenu de la Corbeille ou des Indésirables. */
  emptyMailbox(ctx: EmailContext, mailboxId: string): Promise<void>;
  listMessages(
    ctx: EmailContext,
    q: { mailboxId: string; cursor?: string },
  ): Promise<{ items: MessageSummary[]; next: string | null }>;
  getMessage(ctx: EmailContext, id: string): Promise<Message>;
  updateMessage(
    ctx: EmailContext,
    id: string,
    changes: { seen?: boolean | undefined; mailboxId?: string | undefined },
  ): Promise<void>;
  /** Vers la Corbeille ; définitif depuis la Corbeille. */
  deleteMessage(ctx: EmailContext, id: string): Promise<void>;
  listIdentities(ctx: EmailContext): Promise<MailIdentity[]>;
  createDraft(ctx: EmailContext, input: DraftInput): Promise<Message>;
  /** Remplace un brouillon : le nouveau message a un autre identifiant (D-76). */
  updateDraft(ctx: EmailContext, id: string, input: DraftInput): Promise<Message>;
  /** Envoie un brouillon, rangé ensuite dans Envoyés ; rend les destinataires refusés. */
  sendDraft(ctx: EmailContext, id: string): Promise<{ refused: RefusedRecipient[] }>;
  /** Brouillon de réponse prérempli, pas encore enregistré. */
  prepareReply(
    ctx: EmailContext,
    id: string,
    opts: { all: boolean; timeZone: string },
  ): Promise<PreparedDraft>;
  prepareForward(ctx: EmailContext, id: string, opts: { timeZone: string }): Promise<PreparedDraft>;
  uploadAttachment(
    ctx: EmailContext,
    body: ReadableStream<Uint8Array>,
  ): Promise<{ blobId: string }>;
}

const SUMMARY_PROPERTIES = [
  'id',
  'mailboxIds',
  'keywords',
  'from',
  'to',
  'subject',
  'preview',
  'receivedAt',
  'hasAttachment',
];

const MESSAGE_PROPERTIES = [
  'id',
  'mailboxIds',
  'keywords',
  'from',
  'replyTo',
  'to',
  'cc',
  'bcc',
  'subject',
  'receivedAt',
  'sentAt',
  'size',
  'messageId',
  'inReplyTo',
  'references',
  'textBody',
  'htmlBody',
  'attachments',
  'bodyValues',
];

/** Curseur : position du prochain message et dernier message rendu. */
const encodeCursor = (position: number, last: string) =>
  Buffer.from(`${String(position)}:${last}`).toString('base64url');

function decodeCursor(cursor: string): { position: number; last: string } {
  const match = /^(\d{1,9}):([A-Za-z0-9_-]{1,64})$/.exec(
    Buffer.from(cursor, 'base64url').toString('utf8'),
  );
  if (match?.[1] === undefined || match[2] === undefined) throw new InvalidCursorError();
  return { position: Number(match[1]), last: match[2] };
}

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1);

export function createEmailModule(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob' | 'listIdentities'>;
  pageSize?: number;
}): EmailApi {
  const { mail } = deps;
  const pageSize = deps.pageSize ?? PAGE_SIZE;
  const gateway = createEmailGateway(mail);
  /** Brouillons en cours d'écriture ou d'envoi dans ce processus (une instance de core, D-51). */
  const busy = new Set<string>();

  async function readMailboxes(ctx: MailContext): Promise<JmapMailbox[]> {
    const result = await gateway.call(ctx, [['Mailbox/get', { ids: null }, 'm']]);
    return succeeded(result('m')).list as JmapMailbox[];
  }

  /** Dossiers du compte ; l'Archive, que Stalwart ne crée pas, est ajoutée à la première visite. */
  async function mailboxes(ctx: MailContext): Promise<JmapMailbox[]> {
    const boxes = await readMailboxes(ctx);
    if (boxes.some((box) => box.role === 'archive')) return boxes;
    await gateway.call(ctx, [
      [
        'Mailbox/set',
        { create: { a: { name: 'Archive', role: 'archive', isSubscribed: true } } },
        's',
      ],
    ]);
    return readMailboxes(ctx);
  }

  async function mailboxWith(ctx: MailContext, role: MailboxRole): Promise<string> {
    const box = (await readMailboxes(ctx)).find((m) => m.role === role);
    if (box === undefined) throw new StalwartUnavailableError(`dossier ${role} absent`);
    return box.id;
  }

  async function load(ctx: MailContext, rawId: string): Promise<JmapEmail> {
    const id = messageId.safeParse(rawId);
    if (!id.success) throw new NotFoundError();
    const result = await gateway.call(ctx, [
      [
        'Email/get',
        {
          ids: [id.data],
          properties: MESSAGE_PROPERTIES,
          fetchTextBodyValues: true,
          maxBodyValueBytes: MAX_TEXT_BYTES,
        },
        'g',
      ],
    ]);
    const [email] = succeeded(result('g')).list as JmapEmail[];
    if (email === undefined) throw new NotFoundError();
    return email;
  }

  async function loadDraft(ctx: MailContext, id: string): Promise<JmapEmail> {
    const email = await load(ctx, id);
    if (email.keywords?.$draft !== true) throw new NotFoundError();
    return email;
  }

  async function update(ctx: MailContext, id: string, patch: Args): Promise<void> {
    const result = await gateway.call(ctx, [['Email/set', { update: { [id]: patch } }, 'u']]);
    const refused = refusal(succeeded(result('u')), 'notUpdated', id);
    if (refused?.type === 'notFound') throw new NotFoundError();
    if (refused !== undefined) throw new StalwartUnavailableError(`refus ${refused.type}`);
  }

  async function destroy(ctx: MailContext, ids: string[]): Promise<Args> {
    const result = await gateway.call(ctx, [['Email/set', { destroy: ids }, 'd']], WRITE_OPTIONS);
    return succeeded(result('d'));
  }

  /** Une seule écriture à la fois par brouillon : un double clic n'envoie pas deux messages. */
  async function exclusively<T>(ctx: MailContext, id: string, task: () => Promise<T>): Promise<T> {
    const key = `${ctx.userId}:${id}`;
    if (busy.has(key)) throw new DraftBusyError();
    busy.add(key);
    try {
      return await task();
    } finally {
      busy.delete(key);
    }
  }

  /** Enregistre un message neuf dans Brouillons ; rien ne reste s'il est trop lourd. */
  async function write(
    ctx: EmailContext,
    input: DraftInput,
    thread: ThreadHeaders,
  ): Promise<string> {
    const identities = await mail.listIdentities(ctx);
    if (identities.length === 0) throw new MailNotAvailableError();
    const identity =
      input.identityId === undefined
        ? identities[0]
        : identities.find((i) => i.id === input.identityId);
    if (identity === undefined) throw new ForbiddenSenderError();
    const people = (list: DraftInput['to']) =>
      list.map(({ name, email }) => ({ name: name ?? null, email }));
    const result = await gateway.call(
      ctx,
      [
        [
          'Email/set',
          {
            create: {
              d: {
                mailboxIds: { [await mailboxWith(ctx, 'drafts')]: true },
                keywords: { $draft: true, $seen: true },
                from: [{ name: ctx.displayName, email: identity.email }],
                to: people(input.to),
                cc: people(input.cc),
                bcc: people(input.bcc),
                subject: input.subject,
                // Sans lui, Stalwart en écrit un au domaine technique des comptes.
                messageId: [`${randomUUID()}@${domainOf(identity.email)}`],
                ...(thread.inReplyTo.length === 0 ? {} : { inReplyTo: thread.inReplyTo }),
                ...(thread.references.length === 0 ? {} : { references: thread.references }),
                bodyValues: { text: { value: input.text } },
                textBody: [{ partId: 'text', type: 'text/plain' }],
                attachments: input.attachments.map(({ blobId, name, type }) => ({
                  blobId,
                  name,
                  // Une pièce n'est jamais une enveloppe MIME que Stalwart irait interpréter.
                  type: /^(multipart|message)\//i.test(type) ? 'application/octet-stream' : type,
                  disposition: 'attachment',
                })),
              },
            },
          },
          'c',
        ],
      ],
      WRITE_OPTIONS,
    );
    const args = succeeded(result('c'));
    const created = (args.created as Record<string, { id: string; size: number }> | undefined)?.d;
    if (created === undefined) {
      const type = refusal(args, 'notCreated', 'd')?.type ?? 'inconnu';
      // Contenu inexistant ou d'un autre compte : même réponse.
      if (type === 'blobNotFound') throw new NotFoundError();
      if (type === 'tooLarge') throw new MessageTooLargeError();
      throw new StalwartUnavailableError(`brouillon refusé (${type})`);
    }
    if (created.size > ctx.maxMessageBytes) {
      await destroy(ctx, [created.id]);
      throw new MessageTooLargeError();
    }
    return created.id;
  }

  /** Écrit le nouveau brouillon avant de détruire l'ancien : une panne ne perd rien. */
  async function replace(
    ctx: EmailContext,
    old: JmapEmail,
    input: DraftInput,
    thread: ThreadHeaders,
  ): Promise<string> {
    const id = await write(ctx, input, thread);
    if (refusal(await destroy(ctx, [old.id]), 'notDestroyed', old.id) !== undefined) {
      // L'ancien a disparu entre-temps (autre onglet, autre client) : pas de doublon.
      await destroy(ctx, [id]);
      throw new NotFoundError();
    }
    return id;
  }

  const ownThread = (email: JmapEmail): ThreadHeaders => ({
    inReplyTo: email.inReplyTo ?? [],
    references: email.references ?? [],
  });

  const parentThread = async (ctx: MailContext, id: string): Promise<ThreadHeaders> => {
    const parent = await load(ctx, id);
    return threadOf({ ...ownThread(parent), messageId: parent.messageId?.[0] ?? null });
  };

  function toParent(email: JmapEmail): ParentMessage {
    const { id, from, replyTo, to, cc, subject, date, text, attachments } = toMessage(email);
    return {
      ...{ id, from, replyTo, to, cc, subject, date, text, attachments },
      ...ownThread(email),
      messageId: email.messageId?.[0] ?? null,
    };
  }

  /** Dépose le message ; rend les destinataires refusés, ou lève si aucun n'est accepté. */
  async function submit(
    ctx: EmailContext,
    emailId: string,
    identityId: string,
  ): Promise<RefusedRecipient[]> {
    const boxes = await readMailboxes(ctx);
    const boxId = (role: MailboxRole) => {
      const box = boxes.find((m) => m.role === role);
      if (box === undefined) throw new StalwartUnavailableError(`dossier ${role} absent`);
      return box.id;
    };
    const [sent, drafts] = [boxId('sent'), boxId('drafts')];
    const result = await gateway.call(
      ctx,
      [
        [
          'EmailSubmission/set',
          {
            create: { s: { identityId, emailId } },
            // Dans la même requête : un message parti ne reste jamais un brouillon à renvoyer.
            onSuccessUpdateEmail: {
              '#s': {
                mailboxIds: { [sent]: true },
                'keywords/$draft': null,
                'keywords/$seen': true,
              },
            },
          },
          's',
        ],
      ],
      WRITE_OPTIONS,
    );
    const args = succeeded(result('s'));
    const created = (args.created as Record<string, { id: string }> | undefined)?.s;
    if (created === undefined) {
      const type = refusal(args, 'notCreated', 's')?.type ?? 'inconnu';
      if (type === 'forbiddenFrom') throw new ForbiddenSenderError();
      // MAIL FROM refusé : aucun envoi permis à ce compte (plafond à zéro, D-78).
      if (type === 'forbiddenMailFrom' || type === 'forbiddenToSend') {
        throw new SendLimitReachedError();
      }
      if (type === 'noRecipients') throw new NoRecipientError();
      if (type === 'invalidRecipients' || type === 'tooManyRecipients') {
        throw new RecipientsRefusedError();
      }
      if (type === 'tooLarge') throw new MessageTooLargeError();
      throw new StalwartUnavailableError(`envoi refusé (${type})`);
    }
    // Un destinataire refusé n'est pas un échec de la soumission (fait 21) : lire son état.
    const status = await gateway.call(ctx, [
      ['EmailSubmission/get', { ids: [created.id], properties: ['deliveryStatus'] }, 'g'],
    ]);
    const [submission] = succeeded(status('g')).list as {
      deliveryStatus?: Record<string, { delivered?: string; smtpReply?: string }>;
    }[];
    const states = Object.entries(submission?.deliveryStatus ?? {});
    const refused = states
      .filter(([, state]) => state.delivered === 'no')
      .map(([email, state]): RefusedRecipient => ({
        email,
        // 4xx : limite de débit de Stalwart ; 5xx : adresse refusée.
        reason: /^\s*4\d\d\b/.test(state.smtpReply ?? '') ? 'limit' : 'unknown',
      }));
    if (states.length > 0 && refused.length === states.length) {
      await update(ctx, emailId, { mailboxIds: { [drafts]: true }, 'keywords/$draft': true });
      throw refused.some((r) => r.reason === 'limit')
        ? new SendLimitReachedError()
        : new RecipientsRefusedError();
    }
    return refused;
  }

  return {
    async listMailboxes(ctx) {
      return toMailboxes(await mailboxes(ctx), ctx.locale);
    },

    async emptyMailbox(ctx, mailboxId) {
      const box = (await readMailboxes(ctx)).find((m) => m.id === mailboxId);
      if (box === undefined) throw new NotFoundError();
      if (box.role !== 'trash' && box.role !== 'junk') throw new MailboxNotEmptiableError();
      for (;;) {
        const result = await gateway.call(ctx, [
          ['Email/query', { filter: { inMailbox: box.id }, limit: SET_CHUNK }, 'q'],
        ]);
        const ids = succeeded(result('q')).ids as string[];
        if (ids.length === 0) return;
        const destroyed = (await destroy(ctx, ids)).destroyed as string[] | null | undefined;
        // Rien ne part : ne pas tourner sans fin.
        if ((destroyed ?? []).length === 0) {
          throw new StalwartUnavailableError('dossier non vidé');
        }
      }
    },

    async listMessages(ctx, { mailboxId, cursor }) {
      const from = cursor === undefined ? null : decodeCursor(cursor);
      const box = messageId.safeParse(mailboxId);
      if (!box.success) throw new NotFoundError();
      const page = (start: Args) =>
        gateway.call(ctx, [
          ['Mailbox/get', { ids: [box.data], properties: ['id'] }, 'm'],
          [
            'Email/query',
            {
              filter: { inMailbox: box.data },
              sort: [{ property: 'receivedAt', isAscending: false }],
              limit: pageSize,
              calculateTotal: true,
              ...start,
            },
            'q',
          ],
          [
            'Email/get',
            {
              '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
              properties: SUMMARY_PROPERTIES,
            },
            'g',
          ],
        ]);
      let result = await page(from === null ? {} : { anchor: from.last, anchorOffset: 1 });
      if (from !== null && result('q').error === 'anchorNotFound') {
        // Le repère a quitté le dossier : tout a remonté d'au moins un rang.
        result = await page({ position: Math.max(0, from.position - 1) });
      }
      if ((succeeded(result('m')).list as unknown[]).length === 0) throw new NotFoundError();
      const query = succeeded(result('q')) as { ids: string[]; position: number; total: number };
      const byId = new Map(
        (succeeded(result('g')).list as JmapEmail[]).map((email) => [email.id, email]),
      );
      const items = query.ids.flatMap((id) => {
        const email = byId.get(id);
        return email === undefined ? [] : [{ ...toSummary(email), mailboxId: box.data }];
      });
      const last = query.ids.at(-1);
      const end = query.position + query.ids.length;
      return {
        items,
        next: last !== undefined && end < query.total ? encodeCursor(end, last) : null,
      };
    },

    async getMessage(ctx, id) {
      return toMessage(await load(ctx, id));
    },

    async updateMessage(ctx, id, { seen, mailboxId }) {
      if (!messageId.safeParse(id).success) throw new NotFoundError();
      if (
        mailboxId !== undefined &&
        !(await readMailboxes(ctx)).some((box) => box.id === mailboxId)
      ) {
        throw new NotFoundError();
      }
      await update(ctx, id, {
        ...(seen === undefined ? {} : { 'keywords/$seen': seen ? true : null }),
        ...(mailboxId === undefined ? {} : { mailboxIds: { [mailboxId]: true } }),
      });
    },

    async deleteMessage(ctx, id) {
      const email = await load(ctx, id);
      const trash = await mailboxWith(ctx, 'trash');
      if (email.mailboxIds?.[trash] !== true) {
        await update(ctx, email.id, { mailboxIds: { [trash]: true } });
        return;
      }
      const refused = refusal(await destroy(ctx, [email.id]), 'notDestroyed', email.id);
      if (refused !== undefined) throw new NotFoundError();
    },

    async listIdentities(ctx) {
      return (await mail.listIdentities(ctx)).map((i) => ({ ...i, name: ctx.displayName }));
    },

    async createDraft(ctx, raw) {
      const input = draftInput.parse(raw);
      const thread =
        input.inReplyTo === undefined
          ? { inReplyTo: [], references: [] }
          : await parentThread(ctx, input.inReplyTo);
      return toMessage(await load(ctx, await write(ctx, input, thread)));
    },

    async updateDraft(ctx, id, raw) {
      const input = draftInput.parse(raw);
      return exclusively(ctx, id, async () => {
        const old = await loadDraft(ctx, id);
        const thread =
          input.inReplyTo === undefined ? ownThread(old) : await parentThread(ctx, input.inReplyTo);
        return toMessage(await load(ctx, await replace(ctx, old, input, thread)));
      });
    },

    async sendDraft(ctx, id) {
      return exclusively(ctx, id, async () => {
        const draft = await loadDraft(ctx, id);
        const message = toMessage(draft);
        const [from, ...more] = message.from;
        const identity =
          more.length > 0
            ? undefined
            : (await mail.listIdentities(ctx)).find(
                (i) => i.email.toLowerCase() === from?.email.toLowerCase(),
              );
        if (identity === undefined) throw new ForbiddenSenderError();
        if (message.to.length + message.cc.length + message.bcc.length === 0) {
          throw new NoRecipientError();
        }
        // La soumission JMAP ignore la taille permise au compte (fait 31).
        if ((draft.size ?? Infinity) > ctx.maxMessageBytes) throw new MessageTooLargeError();

        let emailId = draft.id;
        const stale = Date.now() - Date.parse(message.date) > STALE_DRAFT_MS;
        // Un brouillon d'un autre client (HTML, adresse inhabituelle) part tel qu'il est.
        if (stale && !message.hasHtml && !message.textTruncated) {
          const { to, cc, bcc, subject, text, attachments } = message;
          const input = draftInput.safeParse({
            ...{ identityId: identity.id, to, cc, bcc, subject, text, attachments },
          });
          if (input.success) emailId = await replace(ctx, draft, input.data, ownThread(draft));
        }
        return { refused: await submit(ctx, emailId, identity.id) };
      });
    },

    async prepareReply(ctx, id, opts) {
      const parent = toParent(await load(ctx, id));
      const identities = await mail.listIdentities(ctx);
      return replyOf(parent, identities, { ...opts, locale: ctx.locale }).draft;
    },

    async prepareForward(ctx, id, opts) {
      const parent = toParent(await load(ctx, id));
      const identities = await mail.listIdentities(ctx);
      return forwardOf(parent, identities, { ...opts, locale: ctx.locale });
    },

    async uploadAttachment(ctx, body) {
      try {
        // Le type déclaré n'est donné qu'au brouillon : ici, des octets.
        return await mail.uploadBlob(
          ctx,
          'mail',
          body,
          'application/octet-stream',
          ctx.maxMessageBytes,
          { timeoutMs: UPLOAD_TIMEOUT_MS },
        );
      } catch (error) {
        throw error instanceof BlobTooLargeError ? new MessageTooLargeError() : error;
      }
    },
  };
}
