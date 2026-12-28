// Cas d'usage du webmail (D-76) : façade REST sur Stalwart, sans table ni cache. L'en-tête `From`
// vient toujours d'une identité du compte ; un objet d'un autre compte est introuvable.
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import {
  AccountConflictError,
  AccountDisabledError,
  BlobTooLargeError,
  type MailApi,
  type MailContext,
  type MailIdentity,
  MailNotAvailableError,
  NotFoundError,
  StalwartResponseTooLargeError,
  refusedWrite,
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
  type SavedDraft,
  type ThreadHeaders,
  threadOf,
} from '../domain/compose.ts';
import {
  ComposeFailedError,
  TextTooLongError,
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
import type { EmailContext } from './context.ts';
import { createConversations } from './conversations.ts';
import { createInvitations, type InvitationsApi } from './invitations.ts';
import {
  AUTH_RESULTS,
  isRaster,
  type JmapEmail,
  type JmapMailbox,
  type Locale,
  type Mailbox,
  type MailboxRole,
  type Message,
  type MessageFilter,
  type MessagePart,
  type ConversationMessage,
  type ListedMessage,
  toMailboxes,
  mailboxesOf,
  toMessage,
  toSummary,
} from '../domain/views.ts';
import { type Args, createEmailGateway, refusal, succeeded } from '../infra/email-jmap.ts';
import { ConflictError, refusedError, settled } from '../infra/conflict.ts';
import { createByteBudget } from '../infra/budget.ts';
import { createGate } from '../infra/gate.ts';
import {
  type ComposedBody,
  createSanitizer,
  MAX_HTML_BYTES,
  type SanitizeOptions,
} from '../infra/sanitize.ts';
import { type ContentGrant, createTicketBox } from '../infra/tickets.ts';

export const EMAIL_MODULE = 'email';
/** Messages par page de la liste. */
export const PAGE_SIZE = 50;
/** Texte lu au plus par message. */
const MAX_TEXT_BYTES = 2 ** 20;
/** Objets par appel `/set` de Stalwart. */
const SET_CHUNK = 500;
/** Délai d'un envoi de pièce jointe, au débit du client. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
/** Pièces jointes envoyées par personne et par heure. */
const ATTACHMENT_BYTES_PER_HOUR = 500 * 2 ** 20;
/** Enregistrement et envoi d'un message qui peut peser 50 Mio. */
const WRITE_OPTIONS = { timeoutMs: 30_000 };
/** Au-delà, un brouillon est récrit avant l'envoi : sa date est celle de son enregistrement. */
const STALE_DRAFT_MS = 60_000;
/** Messages ouverts à la fois dans core : chacun peut tenir une vingtaine de Mio en mémoire. */
const OPEN_SLOTS = 4;
/** Ouvertures en cours ou en attente par utilisateur (onglets, message puis son contenu). */
const OPEN_PER_USER = 8;
/** Un message que l'assainissement refuse n'est pas rejoué pendant ce temps, ni n'importe combien. */
const TEXT_ONLY_MS = 5 * 60_000;
const MAX_TEXT_ONLY = 1_000;
/** Messages d'un fil relus pour retrouver celui auquel on répond. */
const MAX_THREAD = 200;

export interface RefusedRecipient {
  email: string;
  /** `unknown` : adresse refusée ; `limit` : plafond d'envoi atteint. */
  reason: 'unknown' | 'limit';
}

/** Message tel que l'interface l'affiche : les URL vont vers l'origine de contenu, 5 minutes. */
export interface MessageView extends Omit<Message, 'attachments'> {
  /** Version HTML assainie ; null si le message n'en a pas, ou ne peut être montré qu'en texte. */
  html: {
    url: string;
    /** Avec ses images distantes, s'il en cite. */ urlWithImages: string | null;
  } | null;
  attachments: (MessagePart & {
    url: string;
    /** Image affichable. */ previewUrl: string | null;
  })[];
}

export interface ServedHtml {
  html: string;
  /** Images distantes permises par ce ticket. */
  remoteImages: boolean;
}

export interface ServedAttachment {
  name: string;
  type: string;
  disposition: 'attachment' | 'inline';
  size: number;
  body: ReadableStream<Uint8Array>;
}

export interface EmailApi extends InvitationsApi {
  listMailboxes(ctx: EmailContext): Promise<Mailbox[]>;
  /** Détruit le contenu de la Corbeille ou des Indésirables. */
  emptyMailbox(ctx: EmailContext, mailboxId: string): Promise<void>;
  /** Crée un dossier, à la racine ou dans un autre ; un nom ne sert qu'une fois au même endroit. */
  createMailbox(ctx: EmailContext, name: string, parentId?: string): Promise<Mailbox>;
  renameMailbox(ctx: EmailContext, mailboxId: string, name: string): Promise<void>;
  /** Supprime un dossier vide de l'utilisateur ; ne détruit jamais un message. */
  deleteMailbox(ctx: EmailContext, mailboxId: string): Promise<void>;
  /** Messages d'un dossier, ou de tous sauf la Corbeille et les Indésirables. */
  listMessages(
    ctx: EmailContext,
    q: {
      mailboxId?: string;
      cursor?: string;
      /** Ces critères se cumulent (D-130) ; `q` cherche dans tout le message. */
      q?: string | undefined;
      filters?: readonly MessageFilter[] | undefined;
      /** Mots entiers d'un nom, adresse ou domaine ; `to` : destinataire, copie ou copie cachée. */
      from?: string | undefined;
      to?: string | undefined;
      /** Reçu à cet instant ou après, et avant celui-ci (ISO, UTC). */
      since?: string | undefined;
      before?: string | undefined;
      /** Une ligne par échange (D-108) : un dossier entier, sauf Corbeille, Indésirables et Brouillons. */
      grouped?: boolean;
    },
  ): Promise<{ items: ListedMessage[]; next: string | null }>;
  /**
   * Échange d'un message, du plus ancien au plus récent, envois compris, sans la corbeille ni les
   * indésirables : les derniers et lui, ou ceux d'avant `before`. `mailboxId` : dossier regardé, montré en entier. `older` : repère de la suite.
   */
  getConversation(
    ctx: EmailContext,
    id: string,
    q?: { mailboxId?: string; before?: string },
  ): Promise<{ items: ConversationMessage[]; older: string | null }>;
  getMessage(ctx: EmailContext, id: string): Promise<MessageView>;
  updateMessage(
    ctx: EmailContext,
    id: string,
    changes: {
      seen?: boolean | undefined;
      flagged?: boolean | undefined;
      /** Range dans ce dossier. */
      mailboxId?: string | undefined;
      /** Seul dossier quitté ; absent : tous. La Corbeille et les Indésirables prennent tout. */
      from?: string | undefined;
      /** Liste exacte des dossiers, pour revenir en arrière. */
      mailboxIds?: string[] | undefined;
    },
  ): Promise<void>;
  /** Vers la Corbeille ; définitif depuis la Corbeille. */
  /** Met à la corbeille ; `permanent` détruit un message qui y est déjà, et lui seul. */
  deleteMessage(ctx: EmailContext, id: string, opts?: { permanent?: boolean }): Promise<void>;
  listIdentities(ctx: EmailContext): Promise<MailIdentity[]>;
  createDraft(ctx: EmailContext, input: DraftInput): Promise<MessageView>;
  /** Remplace un brouillon : le nouveau message a un autre identifiant (D-76). */
  updateDraft(ctx: EmailContext, id: string, input: DraftInput): Promise<MessageView>;
  /** Brouillon à reprendre dans l'éditeur, avec sa mise en forme (D-107). */
  getDraft(ctx: EmailContext, id: string): Promise<SavedDraft>;
  /** Contenu de l'éditeur, trié ; lève TextTooLongError, ou ComposeFailedError s'il faut réessayer. */
  compose(html: string): Promise<ComposedBody>;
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
    /** Taille annoncée, comptée dans le volume de l'heure. */
    size?: number,
  ): Promise<{ blobId: string }>;
  /** Version HTML d'un ticket, ou null : ticket périmé, message ou compte disparu. */
  openHtml(ticket: string): Promise<ServedHtml | null>;
  openAttachment(ticket: string): Promise<ServedAttachment | null>;
  /** Arrête le worker d'assainissement. */
  close(): Promise<void>;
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
  'preview',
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
  AUTH_RESULTS,
];

/** Ce qu'il faut pour ranger un message ou servir ses pièces, sans lire son corps. */
const LIGHT_PROPERTIES = ['id', 'mailboxIds', 'attachments'];

/** Dossiers toujours listés message par message : on y agit sur chacun, et l'échange les écarte. */
const UNGROUPED: readonly string[] = ['trash', 'junk', 'drafts'];

type Criteria = Omit<Parameters<EmailApi['listMessages']>[1], 'mailboxId' | 'cursor' | 'grouped'>;

/** Ce que l'on liste ; un curseur ne vaut que pour la liste qui l'a rendu. */
const listKey = (mailboxId: string | undefined, wanted: Criteria, grouped: boolean) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        mailboxId ?? null,
        wanted.q ?? null,
        [...(wanted.filters ?? [])].sort(),
        wanted.from ?? null,
        wanted.to ?? null,
        wanted.since ?? null,
        wanted.before ?? null,
        ...(grouped ? ['grouped'] : []),
      ]),
    )
    .digest('base64url')
    .slice(0, 8);

/** Curseur : dernier message rendu, sa date de réception (en secondes) et sa liste. */
const encodeCursor = (last: JmapEmail, key: string) =>
  Buffer.from(
    `${String(Math.floor(Date.parse(last.receivedAt) / 1000))}:${last.id}:${key}`,
  ).toString('base64url');

function decodeCursor(cursor: string, key: string): { at: number; last: string } {
  const match = /^(\d{1,11}):([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{8})$/.exec(
    Buffer.from(cursor, 'base64url').toString('utf8'),
  );
  if (match?.[1] === undefined || match[2] === undefined || match[3] !== key) {
    throw new InvalidCursorError();
  }
  return { at: Number(match[1]), last: match[2] };
}

/** Seconde d'après, au format d'une date JMAP. */
const afterSecond = (at: number) => `${new Date((at + 1) * 1000).toISOString().slice(0, 19)}Z`;

/** Attente, au plus, de la marque « répondu » après un envoi. */
const MARK_WAIT_MS = 2_000;

/** Images incluses dans un message affiché, en octets, au plus. */
const MAX_INLINE_BYTES = 10 * 2 ** 20;

const FILTERS: Readonly<Record<MessageFilter, Args>> = {
  unread: { notKeyword: '$seen' },
  flagged: { hasKeyword: '$flagged' },
  attachment: { hasAttachment: true },
};

/** Conditions JMAP d'une recherche, à remplir toutes. */
const conditionsOf = ({ q, filters = [], from, to, since, before }: Criteria): Args[] => [
  ...(q === undefined ? [] : [{ text: q }]),
  ...[...new Set(filters)].map((filter) => FILTERS[filter]),
  ...(from === undefined ? [] : [{ from }]),
  ...(to === undefined ? [] : [{ operator: 'OR', conditions: [{ to }, { cc: to }, { bcc: to }] }]),
  ...(since === undefined ? [] : [{ after: since }]),
  ...(before === undefined ? [] : [{ before }]),
];

/** Dossier créé par l'utilisateur ; un dossier standard ne se renomme ni ne se supprime. */
function ownMailbox(boxes: readonly JmapMailbox[], id: string): JmapMailbox {
  const box = boxes.find((m) => m.id === id);
  if (box === undefined) throw new NotFoundError();
  if (box.role != null) throw new MailboxProtectedError();
  return box;
}

/** La Corbeille et les Indésirables prennent le message entier : il ne reste visible nulle part. */
const takesAll = (box: JmapMailbox | undefined) => box?.role === 'trash' || box?.role === 'junk';

/**
 * Modification qui range un message dans ces dossiers. Avec `from`, il ne quitte que celui-là (D-106) : ce qu'un
 * autre appareil a rangé entre-temps est gardé. Il sort toujours de la Corbeille et des Indésirables.
 */
function filing(boxes: readonly JmapMailbox[], wanted: readonly string[], from?: string): Args {
  const targets = wanted.map((id) => boxes.find((box) => box.id === id));
  if (targets.length === 0 || targets.includes(undefined)) throw new NotFoundError();
  if (from === undefined || targets.some(takesAll)) {
    return { mailboxIds: Object.fromEntries(wanted.map((id) => [id, true])) };
  }
  const left = boxes.filter((box) => box.id === from || takesAll(box));
  return Object.fromEntries<true | null>([
    ...left.map((box): [string, null] => [`mailboxIds/${box.id}`, null]),
    ...wanted.map((id): [string, true] => [`mailboxIds/${id}`, true]),
  ]);
}

/** Dossiers l'un dans l'autre, au plus : la limite de Stalwart (`maxMailboxDepth`). */
const MAX_DEPTH = 10;

/** Niveau d'un dossier : 1 à la racine, 0 pour la racine elle-même. */
function depthOf(boxes: readonly JmapMailbox[], id: string | null): number {
  let depth = 0;
  for (let at = id; at !== null && depth < MAX_DEPTH; depth++) {
    at = boxes.find((box) => box.id === at)?.parentId ?? null;
  }
  return depth;
}

/** Refuse un nom que l'utilisateur voit déjà au même endroit de sa liste, à la casse près. */
function freeName(
  all: readonly JmapMailbox[],
  locale: Locale,
  wanted: string,
  parentId: string | null,
): void {
  const boxes = all.filter((box) => (box.parentId ?? null) === parentId);
  const key = (name: string) => name.normalize('NFC').toLocaleLowerCase(locale);
  const taken = [
    ...boxes.map((box) => box.name ?? ''),
    ...toMailboxes(boxes, locale).map((box) => box.name),
  ];
  if (taken.some((name) => key(name) === key(wanted))) throw new MailboxNameTakenError();
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1);

export function createEmailModule(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob' | 'downloadBlob' | 'listIdentities'>;
  /** Origine de contenu (`hosts.content`), sans barre finale. */
  contentUrl: string;
  /** Statut du compte (identity) : revérifié à l'ouverture d'un ticket. */
  isActive(ctx: MailContext): Promise<boolean>;
  pageSize?: number;
}): EmailApi {
  const { mail } = deps;
  const pageSize = deps.pageSize ?? PAGE_SIZE;
  const gateway = createEmailGateway(mail);
  const tickets = createTicketBox();
  const sanitizer = createSanitizer();
  /** À part : un long texte à enregistrer ne fait pas attendre ceux qui lisent. */
  const composer = createSanitizer();
  const budget = createByteBudget(ATTACHMENT_BYTES_PER_HOUR);
  const gate = createGate({ slots: OPEN_SLOTS, perUser: OPEN_PER_USER });
  /** Ouvre un message reçu, à son tour. */
  const opening = <T>(ctx: MailContext, task: () => Promise<T>) =>
    gate.run(`${ctx.tenantId}:${ctx.userId}`, task);
  /** Messages que l'assainissement a refusés, jusqu'à cette heure. */
  const textOnly = new Map<string, number>();

  /** Assainit un message ; null : à montrer en texte seul. */
  async function sanitize(ctx: MailContext, id: string, raw: string, options: SanitizeOptions) {
    const key = `${ctx.tenantId}:${ctx.userId}:${id}`;
    if ((textOnly.get(key) ?? 0) > Date.now()) return null;
    textOnly.delete(key);
    const clean = await sanitizer.sanitize(raw, options);
    if (!('textOnly' in clean)) return clean;
    const [oldest] = textOnly.keys();
    if (oldest !== undefined && textOnly.size >= MAX_TEXT_ONLY) textOnly.delete(oldest);
    textOnly.set(key, Date.now() + TEXT_ONLY_MS);
    return null;
  }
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

  async function load(
    ctx: MailContext,
    rawId: string,
    opts: { light?: boolean } = {},
  ): Promise<JmapEmail> {
    const id = messageId.safeParse(rawId);
    if (!id.success) throw new NotFoundError();
    const get = (args: Args) =>
      gateway.call(ctx, [['Email/get', { ids: [id.data], ...args }, 'g']]);
    const light = { properties: opts.light === true ? LIGHT_PROPERTIES : MESSAGE_PROPERTIES };
    const result =
      opts.light === true
        ? await get(light)
        : await get({
            ...light,
            fetchTextBodyValues: true,
            maxBodyValueBytes: MAX_TEXT_BYTES,
          }).catch((error: unknown) => {
            // Le plafond de lecture vaut par partie : avec beaucoup de parties, seul l'aperçu reste.
            if (error instanceof StalwartResponseTooLargeError) return get(light);
            throw error;
          });
    const [email] = succeeded(result('g')).list as JmapEmail[];
    if (email === undefined) throw new NotFoundError();
    return email;
  }

  /** Résumés lus par moitiés tant que la réponse est trop volumineuse. */
  async function summaries(
    ctx: MailContext,
    ids: readonly string[],
    properties: readonly string[] = SUMMARY_PROPERTIES,
  ): Promise<JmapEmail[]> {
    try {
      const result = await gateway.call(ctx, [['Email/get', { ids, properties }, 'g']]);
      // Réduits tout de suite : seules les vues courtes restent en mémoire.
      return (succeeded(result('g')).list as JmapEmail[]).map((email) => ({
        ...email,
        to: (email.to ?? []).slice(0, 100),
        from: (email.from ?? []).slice(0, 100),
      }));
    } catch (error) {
      if (!(error instanceof StalwartResponseTooLargeError) || ids.length < 2) throw error;
      const half = Math.ceil(ids.length / 2);
      const first = await summaries(ctx, ids.slice(0, half), properties);
      return [...first, ...(await summaries(ctx, ids.slice(half), properties))];
    }
  }

  const conversations = createConversations(gateway, {
    light: summaries,
    summaries: (ctx, ids) => summaries(ctx, ids, [...SUMMARY_PROPERTIES, AUTH_RESULTS]),
  });

  async function loadDraft(ctx: MailContext, id: string): Promise<JmapEmail> {
    const email = await load(ctx, id);
    if (email.keywords?.$draft !== true) throw new NotDraftError();
    return email;
  }

  async function update(ctx: MailContext, id: string, patch: Args): Promise<void> {
    await settled(async () => {
      const result = await gateway.call(ctx, [['Email/set', { update: { [id]: patch } }, 'u']]);
      const refused = refusal(succeeded(result('u')), 'notUpdated', id);
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw refusedError(refused);
    });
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

  /** Pose un message neuf dans Brouillons ; rien ne reste s'il est trop lourd. */
  async function store(ctx: EmailContext, email: Args): Promise<string> {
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
                ...email,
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
      throw refusedWrite(type, `brouillon refusé (${type})`);
    }
    if (created.size > ctx.maxMessageBytes) {
      await destroy(ctx, [created.id]);
      throw new MessageTooLargeError();
    }
    return created.id;
  }

  /** Enregistre un brouillon. */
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
    // Sans mise en forme, le message part en texte simple.
    const body =
      input.html === undefined
        ? { formatted: false, html: '', text: input.text }
        : await compose(input.html);
    const people = (list: DraftInput['to']) =>
      list.map(({ name, email }) => ({ name: name ?? null, email }));
    return store(ctx, {
      from: [{ name: ctx.displayName, email: identity.email }],
      to: people(input.to),
      cc: people(input.cc),
      bcc: people(input.bcc),
      subject: input.subject,
      // Sans lui, Stalwart en écrit un au domaine technique des comptes.
      messageId: [`${randomUUID()}@${domainOf(identity.email)}`],
      ...(thread.inReplyTo.length === 0 ? {} : { inReplyTo: thread.inReplyTo }),
      ...(thread.references.length === 0 ? {} : { references: thread.references }),
      bodyValues: {
        text: { value: body.text },
        ...(body.formatted ? { html: { value: body.html } } : {}),
      },
      textBody: [{ partId: 'text', type: 'text/plain' }],
      ...(body.formatted ? { htmlBody: [{ partId: 'html', type: 'text/html' }] } : {}),
      attachments: input.attachments.map(({ blobId, name, type }) => ({
        blobId,
        name,
        // Une pièce n'est jamais une enveloppe MIME que Stalwart irait interpréter.
        type: /^(multipart|message)\//i.test(type) ? 'application/octet-stream' : type,
        disposition: 'attachment',
      })),
    });
  }

  /** Écrit le nouveau brouillon avant de détruire l'ancien : une panne ne perd rien. */
  async function replace(
    ctx: EmailContext,
    old: JmapEmail,
    input: DraftInput,
    thread: ThreadHeaders,
  ): Promise<string> {
    const id = await write(ctx, input, thread);
    try {
      await settled(async (again) => {
        // Envoyé ou rangé par un autre client pendant le conflit : ce n'est plus un brouillon à remplacer.
        if (again) await loadDraft(ctx, old.id);
        const refused = refusal(await destroy(ctx, [old.id]), 'notDestroyed', old.id);
        if (refused === undefined) return;
        throw refused.type === 'forbidden' ? new ConflictError() : new NotFoundError();
      });
    } catch (error) {
      // L'ancien a disparu (autre onglet, autre client) ou reste en place : pas de doublon. Après
      // une panne, on ne sait pas s'il est encore là : le nouveau est gardé.
      if (
        error instanceof NotFoundError ||
        error instanceof NotDraftError ||
        error instanceof ConflictError
      ) {
        await destroy(ctx, [id]);
      }
      throw error;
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

  async function toParent(ctx: MailContext, email: JmapEmail): Promise<ParentMessage> {
    const { id, from, replyTo, to, cc, subject, date, attachments } = toMessage(email);
    const { text } = (await readable(ctx, email)).message;
    return {
      ...{ id, from, replyTo, to, cc, subject, date, text, attachments },
      ...ownThread(email),
      messageId: email.messageId?.[0] ?? null,
    };
  }

  /** Version HTML brute d'un message, ses parties à la suite ; null au-delà de 2 Mio. */
  async function rawHtml(ctx: MailContext, id: string): Promise<string | null> {
    const result = await gateway
      .call(ctx, [
        [
          'Email/get',
          {
            ids: [id],
            properties: ['htmlBody', 'bodyValues'],
            fetchHTMLBodyValues: true,
            maxBodyValueBytes: MAX_HTML_BYTES,
          },
          'h',
        ],
      ])
      .catch((error: unknown) => {
        if (error instanceof StalwartResponseTooLargeError) return null;
        throw error;
      });
    if (result === null) return null;
    const [email] = succeeded(result('h')).list as JmapEmail[];
    if (email === undefined) throw new NotFoundError();
    const parts = (email.htmlBody ?? []).map((part) => ({
      html: part.type?.toLowerCase() === 'text/html',
      value: email.bodyValues?.[part.partId ?? ''],
    }));
    if (parts.some(({ value }) => value?.isTruncated === true)) return null;
    return parts
      .map(({ html, value }) =>
        html
          ? (value?.value ?? '')
          : `<div style="white-space:pre-wrap">${escapeHtml(value?.value ?? '')}</div>`,
      )
      .join('\n');
  }

  /** Message et son texte ; pour un message en HTML seul, le texte est tiré du HTML. */
  async function readable(
    ctx: MailContext,
    email: JmapEmail,
  ): Promise<{ message: Message; html: { remoteImages: boolean } | null }> {
    const message = toMessage(email);
    const raw = message.hasHtml ? await rawHtml(ctx, email.id) : null;
    const html =
      raw === null
        ? null
        : await sanitize(ctx, email.id, raw, { cids: new Map(), remoteImages: false });
    if (message.text.trim() !== '') return { message, html };
    if (html !== null) return { message: { ...message, text: html.text }, html };
    return message.hasHtml || message.textTruncated
      ? { message: { ...message, text: email.preview ?? '', textTruncated: true }, html }
      : { message, html };
  }

  async function compose(html: string): Promise<ComposedBody> {
    const body = await composer.compose(html);
    if (body === 'too-large') throw new TextTooLongError();
    if (body === 'unavailable') throw new ComposeFailedError();
    return body;
  }

  /**
   * Corps d'un brouillon tel que l'éditeur sait le reprendre. Lève plutôt que de rendre un texte vide ou
   * coupé : la première frappe le mettrait à la place du vrai.
   */
  async function editable(
    ctx: MailContext,
    { id, text, textTruncated, hasHtml }: Message,
  ): Promise<Pick<SavedDraft, 'text' | 'html' | 'simplified'>> {
    if (!hasHtml) return { text, html: null, simplified: false };
    const raw = await rawHtml(ctx, id);
    const body = raw === null ? 'too-large' : await composer.compose(raw);
    if (body === 'unavailable') throw new ComposeFailedError();
    if (body === 'too-large') {
      // Trop lourd pour l'éditeur : son texte simple, s'il est entier.
      if (text.trim() === '' || textTruncated) throw new TextTooLongError();
      return { text, html: null, simplified: true };
    }
    return { text: body.text, html: body.html, simplified: body.simplified };
  }

  async function view(ctx: MailContext, email: JmapEmail): Promise<MessageView> {
    const { message, html } = await readable(ctx, email);
    const base = { tenantId: ctx.tenantId, userId: ctx.userId, messageId: email.id };
    const htmlUrl = (images: boolean) =>
      `${deps.contentUrl}/m/${tickets.seal({ ...base, kind: 'html', images })}`;
    const partUrl = (blobId: string, inline: boolean) =>
      `${deps.contentUrl}/a/${tickets.seal({ ...base, kind: 'attachment', blobId, inline })}`;
    return {
      ...message,
      html:
        html === null
          ? null
          : { url: htmlUrl(false), urlWithImages: html.remoteImages ? htmlUrl(true) : null },
      attachments: message.attachments.map((part) => ({
        ...part,
        url: partUrl(part.blobId, false),
        previewUrl: isRaster(part.type) ? partUrl(part.blobId, true) : null,
      })),
    };
  }

  /** Images du message citées par `cid:`, en URL `data:` ; au-delà des bornes, elles manquent. */
  async function inlineImages(ctx: MailContext, email: JmapEmail): Promise<Map<string, string>> {
    const images = new Map<string, string>();
    let budget = MAX_INLINE_BYTES;
    for (const part of (email.attachments ?? []).slice(0, 100)) {
      const { cid, blobId, type } = part;
      const size = part.size ?? Infinity;
      if (typeof cid !== 'string' || typeof blobId !== 'string' || size > budget) continue;
      if (!isRaster(type ?? '') || images.has(cid)) continue;
      budget -= size;
      const { body } = await mail.downloadBlob(ctx, 'mail', blobId);
      const bytes = Buffer.from(await new Response(body).arrayBuffer());
      images.set(cid, `data:${(type ?? '').toLowerCase()};base64,${bytes.toString('base64')}`);
    }
    return images;
  }

  /** Ce que donne un ticket, ou null s'il ne donne plus rien (404 identique dans tous les cas). */
  async function redeem<K extends ContentGrant['kind'], R>(
    ticket: string,
    kind: K,
    serve: (grant: Extract<ContentGrant, { kind: K }>, email: JmapEmail) => Promise<R | null>,
  ): Promise<R | null> {
    const grant = tickets.open(ticket);
    if (grant?.kind !== kind || !(await deps.isActive(grant))) return null;
    try {
      return await serve(
        grant as Extract<ContentGrant, { kind: K }>,
        await load(grant, grant.messageId, { light: true }),
      );
    } catch (error) {
      if (
        error instanceof NotFoundError ||
        error instanceof AccountDisabledError ||
        error instanceof AccountConflictError
      ) {
        return null;
      }
      throw error;
    }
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
    const readStates = async () => {
      const status = await gateway.call(ctx, [
        ['EmailSubmission/get', { ids: [created.id], properties: ['deliveryStatus'] }, 'g'],
      ]);
      const [submission] = succeeded(status('g')).list as {
        deliveryStatus?: Record<string, { delivered?: string; smtpReply?: string }>;
      }[];
      return Object.entries(submission?.deliveryStatus ?? {});
    };
    // Le message est parti : un état illisible n'est pas un échec, qui ferait envoyer deux fois.
    const states = await readStates()
      .catch(readStates)
      .catch(() => []);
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

  /**
   * Pose « répondu » sur le message auquel on répond. Stalwart n'indexe pas `Message-ID` : on le
   * cherche dans le fil du message envoyé.
   */
  async function markAnswered(ctx: MailContext, sent: string, inReplyTo: readonly string[]) {
    const [parent] = inReplyTo;
    if (parent === undefined) return;
    const thread = await gateway.call(ctx, [
      ['Email/get', { ids: [sent], properties: ['threadId'] }, 'e'],
      [
        'Thread/get',
        { '#ids': { resultOf: 'e', name: 'Email/get', path: '/list/*/threadId' } },
        't',
      ],
    ]);
    const [{ emailIds } = { emailIds: [] }] = succeeded(thread('t')).list as {
      emailIds: string[];
    }[];
    const ids = emailIds.filter((id) => id !== sent).slice(-MAX_THREAD);
    if (ids.length === 0) return;
    const found = await gateway.call(ctx, [
      ['Email/get', { ids, properties: ['id', 'messageId'] }, 'g'],
    ]);
    // Un message envoyé avec soi-même en copie existe en deux exemplaires.
    const originals = (succeeded(found('g')).list as JmapEmail[]).filter(
      (email) => email.messageId?.[0] === parent,
    );
    for (const { id } of originals) await update(ctx, id, { 'keywords/$answered': true });
  }

  /** Range dans la boîte de réception ce qui reste d'un dossier disparu. */
  async function rescueFrom(ctx: MailContext, gone: string, inbox: string) {
    const { shared, alone } = await inside(ctx, gone);
    await settled(() => detach(ctx, gone, shared));
    for (const id of alone) await update(ctx, id, { mailboxIds: { [inbox]: true } });
  }

  /** Retire d'un dossier des messages rangés aussi ailleurs ; ceux qui ont disparu entre-temps sont passés. */
  async function detach(ctx: MailContext, box: string, ids: readonly string[]) {
    if (ids.length === 0) return;
    const patch = { [`mailboxIds/${box}`]: null };
    const result = await gateway.call(ctx, [
      ['Email/set', { update: Object.fromEntries(ids.map((id) => [id, patch])) }, 'u'],
    ]);
    const args = succeeded(result('u'));
    for (const id of ids) {
      const refused = refusal(args, 'notUpdated', id);
      if (refused !== undefined && refused.type !== 'notFound') throw refusedError(refused);
    }
  }

  /** Premiers messages d'un dossier : ceux rangés aussi ailleurs, et ceux qui ne sont que là. */
  async function inside(ctx: MailContext, box: string) {
    const result = await gateway.call(ctx, [
      ['Email/query', { filter: { inMailbox: box }, limit: SET_CHUNK }, 'q'],
      [
        'Email/get',
        {
          '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
          properties: ['id', 'mailboxIds'],
        },
        'g',
      ],
    ]);
    const emails = succeeded(result('g')).list as JmapEmail[];
    const elsewhere = (email: JmapEmail) => mailboxesOf(email).some((id) => id !== box);
    return {
      shared: emails.filter(elsewhere).map(({ id }) => id),
      alone: emails.filter((email) => !elsewhere(email)).map(({ id }) => id),
    };
  }

  const invitations = createInvitations({
    gateway,
    mail,
    readMailboxes,
    store,
    submit,
    update,
    destroy,
    opening,
    exclusively,
  });

  return {
    ...invitations,

    async listMailboxes(ctx) {
      return toMailboxes(await mailboxes(ctx), ctx.locale);
    },

    async emptyMailbox(ctx, mailboxId) {
      const box = (await readMailboxes(ctx)).find((m) => m.id === mailboxId);
      if (box === undefined) throw new NotFoundError();
      if (box.role !== 'trash' && box.role !== 'junk') throw new MailboxNotEmptiableError();
      // Un tour arrêté par un conflit est refait, le contenu du dossier relu : un
      // message ressorti entre-temps n'est pas détruit.
      const round = async (): Promise<boolean> => {
        const { shared, alone } = await inside(ctx, box.id);
        if (shared.length + alone.length === 0) return false;
        // Rangé aussi ailleurs : il y reste, il ne quitte que ce dossier.
        await detach(ctx, box.id, shared);
        if (alone.length === 0) return true;
        const args = await destroy(ctx, alone);
        if (((args.destroyed as string[] | null | undefined) ?? []).length > 0) return true;
        // Rien ne part : ne pas tourner sans fin.
        if (alone.some((id) => refusal(args, 'notDestroyed', id)?.type === 'forbidden')) {
          throw new ConflictError();
        }
        throw new StalwartUnavailableError('dossier non vidé');
      };
      while (await settled(round));
    },

    async createMailbox(ctx, name, parentId) {
      const wanted = name.trim();
      const parent = parentId ?? null;
      const boxes = await mailboxes(ctx);
      if (parent !== null && !boxes.some((box) => box.id === parent)) throw new NotFoundError();
      if (depthOf(boxes, parent) >= MAX_DEPTH) throw new MailboxLimitError();
      freeName(boxes, ctx.locale, wanted, parent);
      const result = await gateway.call(ctx, [
        [
          'Mailbox/set',
          { create: { m: { name: wanted, parentId: parent, isSubscribed: true } } },
          's',
        ],
      ]);
      const args = succeeded(result('s'));
      const created = (args.created as Record<string, { id: string }> | null | undefined)?.m;
      if (created === undefined) {
        const type = refusal(args, 'notCreated', 'm')?.type ?? 'inconnu';
        if (type === 'overQuota') throw new MailboxLimitError();
        if (type === 'alreadyExists') throw new MailboxNameTakenError();
        // Conflit d'écriture : un autre onglet a pu créer ce dossier entre-temps.
        freeName(await readMailboxes(ctx), ctx.locale, wanted, parent);
        throw new StalwartUnavailableError(`dossier refusé (${type})`);
      }
      return { id: created.id, role: null, name: wanted, parentId: parent, total: 0, unread: 0 };
    },

    async renameMailbox(ctx, mailboxId, name) {
      const boxes = await readMailboxes(ctx);
      const box = ownMailbox(boxes, mailboxId);
      const wanted = name.trim();
      freeName(
        boxes.filter((other) => other.id !== box.id),
        ctx.locale,
        wanted,
        box.parentId ?? null,
      );
      const result = await gateway.call(ctx, [
        ['Mailbox/set', { update: { [box.id]: { name: wanted } } }, 's'],
      ]);
      const refused = refusal(succeeded(result('s')), 'notUpdated', box.id);
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused?.type === 'alreadyExists') throw new MailboxNameTakenError();
      if (refused !== undefined) throw new StalwartUnavailableError(`refus ${refused.type}`);
    },

    async deleteMailbox(ctx, mailboxId) {
      const boxes = await readMailboxes(ctx);
      const box = ownMailbox(boxes, mailboxId);
      const result = await gateway.call(ctx, [
        // Stalwart refuse lui-même un dossier non vide.
        ['Mailbox/set', { destroy: [box.id], onDestroyRemoveEmails: false }, 's'],
      ]);
      const refused = refusal(succeeded(result('s')), 'notDestroyed', box.id);
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused?.type === 'mailboxHasEmail' || refused?.type === 'mailboxHasChild') {
        throw new MailboxNotEmptyError();
      }
      if (refused !== undefined) throw new StalwartUnavailableError(`refus ${refused.type}`);
      // Un message rangé là pendant la suppression ne serait plus dans aucune liste.
      const inbox = boxes.find((other) => other.role === 'inbox');
      if (inbox === undefined) return;
      const rescue = () => rescueFrom(ctx, box.id, inbox.id);
      await rescue()
        .catch(rescue)
        .catch(() => undefined);
    },

    async listMessages(ctx, { mailboxId, cursor, grouped = false, ...criteria }) {
      const wanted = conditionsOf(criteria);
      const key = listKey(mailboxId, criteria, grouped);
      const from = cursor === undefined ? null : decodeCursor(cursor, key);
      if (mailboxId !== undefined && !messageId.safeParse(mailboxId).success) {
        throw new NotFoundError();
      }
      const boxes = mailboxId === undefined || grouped ? await readMailboxes(ctx) : [];
      const role = boxes.find((box) => box.id === mailboxId)?.role ?? '';
      const collapsed =
        grouped && mailboxId !== undefined && wanted.length === 0 && !UNGROUPED.includes(role);
      const conditions: Args[] = [
        mailboxId === undefined
          ? {
              inMailboxOtherThan: boxes
                .filter((box) => box.role === 'trash' || box.role === 'junk')
                .map((box) => box.id),
            }
          : { inMailbox: mailboxId },
        ...wanted,
      ];
      const properties = collapsed ? [...SUMMARY_PROPERTIES, 'threadId'] : SUMMARY_PROPERTIES;
      const page = (start: Args, opts = { summaries: true }, more: readonly Args[] = []) => {
        const all = [...conditions, ...more];
        return gateway.call(ctx, [
          [
            'Mailbox/get',
            { ids: mailboxId === undefined ? [] : [mailboxId], properties: ['id'] },
            'm',
          ],
          [
            'Email/query',
            {
              filter: all.length === 1 ? all[0] : { operator: 'AND', conditions: all },
              sort: [{ property: 'receivedAt', isAscending: false }],
              // Un de plus : il y a une suite. Compter le tout ferait parcourir la boîte entière.
              limit: pageSize + 1,
              ...(collapsed ? { collapseThreads: true } : {}),
              ...start,
            },
            'q',
          ],
          ...(opts.summaries
            ? ([
                [
                  'Email/get',
                  {
                    '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
                    properties,
                  },
                  'g',
                ],
              ] as const)
            : []),
        ]);
      };
      const read = async (opts?: { summaries: boolean }) => {
        const found = await page(from === null ? {} : { anchor: from.last, anchorOffset: 1 }, opts);
        return from !== null && found('q').error === 'anchorNotFound'
          ? // Le repère a quitté la liste, et d'autres avec lui peut-être (lus, rangés) : on reprend à
            // sa date. Un message de la même seconde peut revenir ; aucun n'est sauté.
            page({}, opts, [{ before: afterSecond(from.at) }])
          : found;
      };
      // En-têtes démesurés : les messages sont relus par petits groupes, la liste reste lisible.
      const result = await read().catch((error: unknown) => {
        if (error instanceof StalwartResponseTooLargeError) return null;
        throw error;
      });
      const listed = result ?? (await read({ summaries: false }));
      if (mailboxId !== undefined && (succeeded(listed('m')).list as unknown[]).length === 0) {
        throw new NotFoundError();
      }
      const query = succeeded(listed('q')) as { ids: string[] };
      const emails =
        result === null
          ? await opening(ctx, () => summaries(ctx, query.ids, properties))
          : (succeeded(result('g')).list as JmapEmail[]);
      const byId = new Map(emails.map((email) => [email.id, email]));
      const shown = query.ids.slice(0, pageSize);
      const exchanges = collapsed
        ? await conversations.of(
            ctx,
            shown.flatMap((id) => byId.get(id) ?? []),
            { boxes, mailboxId },
          )
        : undefined;
      const items = shown.flatMap((id) => {
        const email = byId.get(id);
        if (email === undefined) return [];
        const summary = toSummary(email);
        const conversation = exchanges?.get(email.threadId ?? '');
        return [
          {
            ...summary,
            ...(mailboxId === undefined ? {} : { mailboxId }),
            ...(conversation === undefined ? {} : { conversation }),
          },
        ];
      });
      const last = shown.map((id) => byId.get(id)).findLast((email) => email !== undefined);
      return {
        items,
        next: last !== undefined && query.ids.length > pageSize ? encodeCursor(last, key) : null,
      };
    },

    async getConversation(ctx, id, q = {}) {
      const wanted = [id, q.before ?? id, q.mailboxId ?? id];
      if (!wanted.every((one) => messageId.safeParse(one).success)) throw new NotFoundError();
      return opening(ctx, async () => conversations.read(ctx, id, await readMailboxes(ctx), q));
    },

    async getMessage(ctx, id) {
      return opening(ctx, async () => view(ctx, await load(ctx, id)));
    },

    async updateMessage(ctx, id, { seen, flagged, mailboxId, from, mailboxIds }) {
      if (!messageId.safeParse(id).success) throw new NotFoundError();
      const wanted = mailboxIds ?? (mailboxId === undefined ? undefined : [mailboxId]);
      await update(ctx, id, {
        ...(seen === undefined ? {} : { 'keywords/$seen': seen ? true : null }),
        ...(flagged === undefined ? {} : { 'keywords/$flagged': flagged ? true : null }),
        ...(wanted === undefined ? {} : filing(await readMailboxes(ctx), wanted, from)),
      });
    },

    async deleteMessage(ctx, id, { permanent = false } = {}) {
      // Relu à chaque essai : un message ressorti de la corbeille entre-temps n'est pas détruit.
      const filed = await settled(async () => {
        const email = await load(ctx, id, { light: true });
        const trash = await mailboxWith(ctx, 'trash');
        const elsewhere = mailboxesOf(email).some((box) => box !== trash);
        if (elsewhere && permanent && email.mailboxIds?.[trash] === true) {
          // Aussi dans un autre dossier (copie IMAP) : il y reste, on ne détruit que ce qui n'est qu'ici.
          return { [`mailboxIds/${trash}`]: null };
        }
        if (elsewhere) return { mailboxIds: { [trash]: true } };
        // Demande répétée : le message est déjà là où on le voulait.
        if (!permanent) return undefined;
        const refused = refusal(await destroy(ctx, [email.id]), 'notDestroyed', email.id);
        if (refused?.type === 'notFound') throw new NotFoundError();
        if (refused !== undefined) throw refusedError(refused);
        return undefined;
      });
      if (filed !== undefined) await update(ctx, id, filed);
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
      return view(ctx, await load(ctx, await write(ctx, input, thread)));
    },

    async updateDraft(ctx, id, raw) {
      const input = draftInput.parse(raw);
      return exclusively(ctx, id, async () => {
        const old = await loadDraft(ctx, id);
        const thread =
          input.inReplyTo === undefined ? ownThread(old) : await parentThread(ctx, input.inReplyTo);
        return view(ctx, await load(ctx, await replace(ctx, old, input, thread)));
      });
    },

    compose,

    async getDraft(ctx, id) {
      return opening(ctx, async () => {
        const message = toMessage(await loadDraft(ctx, id));
        const { from, to, cc, bcc, subject, attachments } = message;
        const parts = attachments.map(({ blobId, name, type, size }) => ({
          ...{ blobId, name, type, size },
        }));
        const body = await editable(ctx, message);
        const head = { from: from[0]?.email ?? null, to, cc, bcc, subject, attachments: parts };
        return { ...head, ...body };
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
        const own =
          stale && !message.textTruncated
            ? await editable(ctx, message).catch((error: unknown) => {
                if (error instanceof TextTooLongError || error instanceof ComposeFailedError) {
                  return null;
                }
                throw error;
              })
            : null;
        if (own?.simplified === false) {
          const { to, cc, bcc, subject, attachments } = message;
          const body = own.html === null ? { text: own.text } : { html: own.html };
          const input = draftInput.safeParse({
            ...{ identityId: identity.id, to, cc, bcc, subject, attachments, ...body },
          });
          if (input.success) emailId = await replace(ctx, draft, input.data, ownThread(draft));
        }
        const refused = await submit(ctx, emailId, identity.id);
        // Le message est parti : une marque manquante sur l'original n'est pas un échec, et on ne fait
        // pas attendre longtemps après elle.
        await Promise.race([
          markAnswered(ctx, emailId, draft.inReplyTo ?? []).catch(() => undefined),
          setTimeout(MARK_WAIT_MS, undefined, { ref: false }),
        ]);
        return { refused };
      });
    },

    async prepareReply(ctx, id, opts) {
      const parent = await opening(ctx, async () => toParent(ctx, await load(ctx, id)));
      const identities = await mail.listIdentities(ctx);
      return replyOf(parent, identities, { ...opts, locale: ctx.locale }).draft;
    },

    async prepareForward(ctx, id, opts) {
      const parent = await opening(ctx, async () => toParent(ctx, await load(ctx, id)));
      const identities = await mail.listIdentities(ctx);
      return forwardOf(parent, identities, { ...opts, locale: ctx.locale });
    },

    async uploadAttachment(ctx, body, size = 0) {
      try {
        // Le type déclaré n'est donné qu'au brouillon : ici, des octets.
        budget.take(`${ctx.tenantId}:${ctx.userId}`, size);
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

    openHtml: (ticket) =>
      redeem(ticket, 'html', (grant, email) =>
        opening(grant, async () => {
          const raw = await rawHtml(grant, email.id);
          if (raw === null) return null;
          const cids = /cid:/i.test(raw) ? await inlineImages(grant, email) : new Map();
          const options = { cids, remoteImages: grant.images };
          const clean = await sanitize(grant, email.id, raw, options);
          return clean === null ? null : { html: clean.html, remoteImages: grant.images };
        }),
      ),

    openAttachment: (ticket) =>
      redeem(ticket, 'attachment', async (grant, email) => {
        const part = toMessage(email).attachments.find((a) => a.blobId === grant.blobId);
        if (part === undefined) return null;
        const inline = grant.inline && isRaster(part.type);
        const { size, body } = await mail.downloadBlob(grant, 'mail', part.blobId);
        return {
          name: part.name,
          // Le type déclaré par l'expéditeur ne sort que pour une image affichée.
          type: inline ? part.type.toLowerCase() : 'application/octet-stream',
          disposition: inline ? ('inline' as const) : ('attachment' as const),
          size,
          body,
        };
      }),

    close: async () => {
      await Promise.all([sanitizer.close(), composer.close()]);
    },
  };
}
