// Vues du webmail rendues par la façade (D-76) et lecture des objets JMAP Mail de Stalwart. Tout ce
// qui vient d'un message (noms, sujet, types) est écrit par l'expéditeur : jamais de confiance.

import type { IMPORT_HEADER } from './import-mark.ts';
import { senderVerified } from './sender-check.ts';

export type Locale = 'fr' | 'en';

export interface Address {
  name: string | null;
  email: string;
}

export interface Mailbox {
  id: string;
  /** Rôle standard, ou null pour un dossier créé par l'utilisateur dans un autre client. */
  role: MailboxRole | null;
  name: string;
  parentId: string | null;
  total: number;
  unread: number;
}

export interface MessageSummary {
  id: string;
  /** Dossier où on le voit ; l'un des siens quand on ne regarde pas un dossier. */
  mailboxId: string;
  /** Tous ses dossiers (D-106). */
  mailboxIds: string[];
  from: Address[];
  to: Address[];
  subject: string;
  preview: string;
  receivedAt: string;
  seen: boolean;
  /** Suivi (étoile). */
  flagged: boolean;
  /** Une réponse est partie. */
  answered: boolean;
  draft: boolean;
  hasAttachment: boolean;
}

/** Ce que la liste garde. */
export const MESSAGE_FILTERS = ['unread', 'flagged', 'attachment'] as const;
export type MessageFilter = (typeof MESSAGE_FILTERS)[number];

export interface Attachment {
  blobId: string;
  name: string;
  type: string;
  size: number;
}

/** Pièce d'un message reçu ; `inline` : image citée par la version HTML. */
export interface MessagePart extends Attachment {
  inline: boolean;
}

/** Images affichables sans risque : jamais SVG, qui est un document. */
export const RASTER_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];
export const isRaster = (type: string): boolean => RASTER_TYPES.includes(type.toLowerCase());

export interface Message {
  id: string;
  /** Dossier où on le voit ; l'un des siens quand on ne regarde pas un dossier. */
  mailboxId: string;
  /** Tous ses dossiers (D-106). */
  mailboxIds: string[];
  from: Address[];
  /** Domaine de l'expéditeur authentifié ; null pour un message venu de la même instance. */
  senderVerified: boolean | null;
  replyTo: Address[];
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  /** Date écrite par l'expéditeur, sinon celle de la réception. */
  date: string;
  receivedAt: string;
  seen: boolean;
  /** Suivi (étoile). */
  flagged: boolean;
  /** Une réponse est partie. */
  answered: boolean;
  draft: boolean;
  /** Version texte ; vide si le message n'a qu'une version HTML. */
  text: string;
  textTruncated: boolean;
  hasHtml: boolean;
  attachments: MessagePart[];
}

/** Rôles standards, dans l'ordre d'affichage. */
export const MAILBOX_ROLES = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'] as const;
export type MailboxRole = (typeof MAILBOX_ROLES)[number];

const MAILBOX_NAMES: Readonly<Record<Locale, Readonly<Record<MailboxRole, string>>>> = {
  fr: {
    inbox: 'Boîte de réception',
    drafts: 'Brouillons',
    sent: 'Envoyés',
    archive: 'Archives',
    junk: 'Indésirables',
    trash: 'Corbeille',
  },
  en: {
    inbox: 'Inbox',
    drafts: 'Drafts',
    sent: 'Sent',
    archive: 'Archive',
    junk: 'Junk',
    trash: 'Trash',
  },
};

export interface JmapMailbox {
  id: string;
  name?: string | null;
  role?: string | null;
  parentId?: string | null;
  totalEmails?: number;
  unreadEmails?: number;
}

export interface JmapPart {
  partId?: string | null;
  blobId?: string | null;
  size?: number;
  name?: string | null;
  type?: string | null;
  cid?: string | null;
}

/** En-têtes Authentication-Results bruts, dans l'ordre du message (RFC 8621 §4.1.3). */
export const AUTH_RESULTS = 'header:Authentication-Results:asRaw:all';

export interface JmapEmail {
  [AUTH_RESULTS]?: string[] | null;
  [IMPORT_HEADER]?: string[] | null;
  id: string;
  mailboxIds?: Record<string, boolean>;
  keywords?: Record<string, boolean>;
  from?: Address[] | null;
  replyTo?: Address[] | null;
  to?: Address[] | null;
  cc?: Address[] | null;
  bcc?: Address[] | null;
  subject?: string | null;
  preview?: string | null;
  receivedAt: string;
  sentAt?: string | null;
  size?: number;
  hasAttachment?: boolean;
  messageId?: string[] | null;
  inReplyTo?: string[] | null;
  references?: string[] | null;
  textBody?: JmapPart[];
  htmlBody?: JmapPart[];
  attachments?: JmapPart[];
  bodyValues?: Record<string, { value: string; isTruncated?: boolean }>;
}

const isRole = (role: string | null | undefined): role is MailboxRole =>
  (MAILBOX_ROLES as readonly (string | null | undefined)[]).includes(role);

const rank = (role: MailboxRole | null) =>
  role === null ? MAILBOX_ROLES.length : MAILBOX_ROLES.indexOf(role);

/** Dossiers standards d'abord, dans leur ordre ; les autres ensuite, par nom. */
export function toMailboxes(boxes: readonly JmapMailbox[], locale: Locale): Mailbox[] {
  const collator = new Intl.Collator(locale);
  return boxes
    .map((box) => {
      const role = isRole(box.role) ? box.role : null;
      return {
        id: box.id,
        role,
        name: role === null ? (box.name ?? '') : MAILBOX_NAMES[locale][role],
        parentId: box.parentId ?? null,
        total: box.totalEmails ?? 0,
        unread: box.unreadEmails ?? 0,
      };
    })
    .sort((a, b) => rank(a.role) - rank(b.role) || collator.compare(a.name, b.name));
}

/** Destinataires rendus au plus par message d'une liste. */
const SUMMARY_ADDRESSES = 20;
/** Adresses rendues au plus par champ. */
const MAX_ADDRESSES = 1_000;

/**
 * Caractères de commande, et ceux qui inversent le sens de lecture : un nom ne peut pas cacher une
 * extension ni une adresse. Les liaisons des émojis et de certaines écritures sont gardées.
 */
const visible = (text: string) =>
  text.replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '_');

/** Domaine hors de l'alphabet latin : montré en punycode, car il peut imiter un autre domaine. */
function asciiDomain(email: string): string {
  const at = email.lastIndexOf('@') + 1;
  const domain = email.slice(at);
  if (/^[\p{Script=Latin}\d.-]*$/u.test(domain)) return email;
  const url = URL.parse(`http://${domain}`);
  return email.slice(0, at) + (url === null ? domain : url.hostname);
}

const addresses = (list: Address[] | null | undefined): Address[] =>
  (list ?? []).slice(0, MAX_ADDRESSES).map(({ name, email }) => ({
    name: name === null ? null : visible(name),
    email: visible(asciiDomain(email)),
  }));

export const mailboxesOf = (email: JmapEmail): string[] =>
  Object.entries(email.mailboxIds ?? {}).flatMap(([id, inside]) => (inside ? [id] : []));

export function toSummary(email: JmapEmail): MessageSummary {
  return {
    id: email.id,
    mailboxId: mailboxesOf(email)[0] ?? '',
    mailboxIds: mailboxesOf(email),
    from: addresses(email.from),
    to: addresses(email.to?.slice(0, SUMMARY_ADDRESSES)),
    subject: visible(email.subject ?? '').slice(0, 1_000),
    preview: email.preview ?? '',
    receivedAt: email.receivedAt,
    seen: email.keywords?.$seen === true,
    flagged: email.keywords?.$flagged === true,
    answered: email.keywords?.$answered === true,
    draft: email.keywords?.$draft === true,
    hasAttachment: email.hasAttachment === true,
  };
}

export const hasHtml = (email: JmapEmail): boolean =>
  (email.htmlBody ?? []).some((part) => part.type?.toLowerCase() === 'text/html');

export function toMessage(email: JmapEmail): Message {
  const texts = (email.textBody ?? [])
    .filter((part) => part.type?.toLowerCase() === 'text/plain')
    .map((part) => email.bodyValues?.[part.partId ?? '']);
  return {
    id: email.id,
    mailboxId: mailboxesOf(email)[0] ?? '',
    mailboxIds: mailboxesOf(email),
    from: addresses(email.from),
    senderVerified: senderVerified(email[AUTH_RESULTS], addresses(email.from)),
    replyTo: addresses(email.replyTo),
    to: addresses(email.to),
    cc: addresses(email.cc),
    bcc: addresses(email.bcc),
    subject: visible(email.subject ?? '').slice(0, 1_000),
    date: email.sentAt ?? email.receivedAt,
    receivedAt: email.receivedAt,
    seen: email.keywords?.$seen === true,
    flagged: email.keywords?.$flagged === true,
    answered: email.keywords?.$answered === true,
    draft: email.keywords?.$draft === true,
    text: texts.map((value) => value?.value ?? '').join('\n'),
    textTruncated: texts.some((value) => value === undefined || value.isTruncated === true),
    hasHtml: hasHtml(email),
    attachments: (email.attachments ?? []).flatMap((part) =>
      typeof part.blobId === 'string'
        ? [
            {
              blobId: part.blobId,
              name: visible(part.name ?? '').slice(0, 255),
              type: part.type ?? 'application/octet-stream',
              size: part.size ?? 0,
              inline: hasHtml(email) && typeof part.cid === 'string' && isRaster(part.type ?? ''),
            },
          ]
        : [],
    ),
  };
}
