// Rédaction (D-76, D-107) : brouillon en texte simple ou mis en forme, réponse et transfert préremplis. Aucune valeur reçue
// (d'un message ou de l'appelant) ne doit pouvoir ajouter un en-tête ni un destinataire.
import { z } from 'zod';
import type { Address, Attachment, Locale } from './views.ts';

/** Destinataires, pièces jointes et texte d'un brouillon, au plus. */
export const MAX_RECIPIENTS = 100;
export const MAX_ATTACHMENTS = 100;
export const MAX_TEXT_LENGTH = 1_000_000;
/** Large : c'est le tri qui dit « trop long », avec une erreur que l'appli sait expliquer. */
const MAX_HTML_LENGTH = 4 * 2 ** 20;
/** Références gardées : la première (racine du fil) et les dernières. */
const MAX_REFERENCES = 50;
const MAX_QUOTE_LENGTH = 200_000;

// Ni espace, ni contrôle, ni ponctuation de liste d'adresses (RFC 5322 §3.4).
const ATOM = String.raw`[^\s\p{C}@"<>(),:;\\\[\]]`;
export const EMAIL = new RegExp(`^${ATOM}{1,64}@${ATOM}{1,255}$`, 'u');
const ONE_LINE = /^[^\p{Cc}\p{Zl}\p{Zp}]*$/u;

/** Identifiant de message JMAP, tel qu'il peut figurer dans une URL. */
export const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const blobId = z.string().regex(/^[A-Za-z0-9_-]{1,255}$/);

const recipient = z
  .object({
    name: z.string().max(200).regex(ONE_LINE).nullish(),
    email: z.string().regex(EMAIL),
  })
  .strict();
const recipients = z.array(recipient).max(MAX_RECIPIENTS).default([]);

export const draftInput = z
  .object({
    /** Adresse d'expédition (`GET identities`) ; la première par défaut. */
    identityId: messageId.optional(),
    to: recipients,
    cc: recipients,
    bcc: recipients,
    subject: z.string().max(900).regex(ONE_LINE).default(''),
    text: z.string().max(MAX_TEXT_LENGTH).default(''),
    /** Contenu de l'éditeur, à la place de `text` : core le trie et en tire le texte simple. */
    html: z.string().max(MAX_HTML_LENGTH).optional(),
    attachments: z
      .array(
        z
          .object({
            blobId,
            name: z.string().max(255).regex(ONE_LINE),
            type: z
              .string()
              .max(127)
              .regex(/^[\w.+-]+\/[\w.+-]+$/),
            size: z.number().int().min(0).optional(),
          })
          .strict(),
      )
      .max(MAX_ATTACHMENTS)
      .default([]),
    /** Message auquel ce brouillon répond : core en tire `In-Reply-To` et `References`. */
    inReplyTo: messageId.optional(),
  })
  .strict()
  .refine(({ html, text }) => html === undefined || text === '', { path: ['html'] });
export type DraftInput = z.infer<typeof draftInput>;

export interface ThreadHeaders {
  inReplyTo: string[];
  references: string[];
}

/** Message auquel on répond, ou que l'on transfère. */
export interface ParentMessage extends ThreadHeaders {
  id: string;
  from: Address[];
  replyTo: Address[];
  to: Address[];
  cc: Address[];
  subject: string;
  date: string;
  messageId: string | null;
  text: string;
  attachments: Attachment[];
}

export interface PrefillOptions {
  locale: Locale;
  /** Fuseau de la date citée (nom IANA). */
  timeZone: string;
}

/** Brouillon prérempli, pas encore enregistré. */
export type PreparedDraft = Omit<DraftInput, 'to' | 'cc' | 'bcc' | 'attachments' | 'html'> & {
  to: Address[];
  cc: Address[];
  bcc: Address[];
  attachments: Attachment[];
};

/** Brouillon enregistré, tel que l'éditeur le reprend. */
export type SavedDraft = PreparedDraft & {
  /** Adresse d'expédition écrite dans le brouillon. */
  from: string | null;
  /** Texte mis en forme ; null si le brouillon n'en a pas. */
  html: string | null;
  /** Écrit ailleurs avec une mise en forme que l'éditeur ne garde pas. */
  simplified: boolean;
};

const key = (email: string) => email.toLowerCase();
const oneLine = (value: string) => value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();

/** Adresses utilisables d'une liste, chacune une fois, sauf celles de `except`. */
function usable(list: readonly Address[], except: ReadonlySet<string>): Address[] {
  const seen = new Set(except);
  return list.flatMap((address) => {
    // `email` peut être absent ou mal formé dans un message reçu.
    if (typeof address.email !== 'string' || !EMAIL.test(address.email)) return [];
    if (seen.has(key(address.email))) return [];
    seen.add(key(address.email));
    const name = oneLine(address.name ?? '').slice(0, 200);
    return [{ name: name === '' ? null : name, email: address.email }];
  });
}

const MESSAGE_ID = /^[^\s\p{C}<>]{1,250}$/u;

/** En-têtes d'une réponse (RFC 5322 §3.6.4). */
export function threadOf(parent: ThreadHeaders & Pick<ParentMessage, 'messageId'>): ThreadHeaders {
  const valid = (ids: readonly string[]) => ids.filter((id) => MESSAGE_ID.test(id));
  const own = valid(parent.messageId === null ? [] : [parent.messageId]);
  const inherited = valid(parent.references);
  const ancestors =
    inherited.length === 0 && parent.inReplyTo.length === 1 ? valid(parent.inReplyTo) : inherited;
  const all = [...ancestors.filter((id) => !own.includes(id)), ...own];
  return {
    inReplyTo: own,
    references:
      all.length <= MAX_REFERENCES
        ? all
        : [...all.slice(0, 1), ...all.slice(-(MAX_REFERENCES - 1))],
  };
}

const WORDS = {
  fr: {
    at: 'à',
    wrote: (date: string, who: string) => `Le ${date}, ${who} a écrit :`,
    forwarded: '---------- Message transféré ----------',
    from: 'De :',
    date: 'Date :',
    subject: 'Objet :',
    to: 'À :',
    cc: 'Cc :',
  },
  en: {
    at: 'at',
    wrote: (date: string, who: string) => `On ${date}, ${who} wrote:`,
    forwarded: '---------- Forwarded message ----------',
    from: 'From:',
    date: 'Date:',
    subject: 'Subject:',
    to: 'To:',
    cc: 'Cc:',
  },
} as const;

function dateText(iso: string, { locale, timeZone }: PrefillOptions): string {
  const date = new Date(iso);
  const tag = locale === 'fr' ? 'fr-FR' : 'en-GB';
  const day = new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone }).format(date);
  const time = new Intl.DateTimeFormat(tag, { timeStyle: 'short', timeZone }).format(date);
  return `${day} ${WORDS[locale].at} ${time}`;
}

const prefixed = (prefix: string, known: RegExp, subject: string) =>
  (known.test(subject) ? oneLine(subject) : `${prefix} ${oneLine(subject)}`).trim().slice(0, 900);

/** Identité à qui le message était adressé, sinon la première. */
function identityFor(
  parent: ParentMessage,
  identities: readonly { id: string; email: string }[],
): { identityId?: string } {
  const named = new Set([...parent.to, ...parent.cc, ...parent.from].map((a) => key(a.email)));
  const found = identities.find((i) => named.has(key(i.email))) ?? identities[0];
  return found === undefined ? {} : { identityId: found.id };
}

export function replyOf(
  parent: ParentMessage,
  identities: readonly { id: string; email: string }[],
  opts: PrefillOptions & { all: boolean },
): { draft: PreparedDraft; headers: ThreadHeaders } {
  const self = new Set(identities.map((i) => key(i.email)));
  const author = parent.replyTo.length > 0 ? parent.replyTo : parent.from;
  // Répondre à son propre message envoyé, c'est le poursuivre avec ses destinataires.
  const fromSelf = author.length > 0 && author.every((a) => self.has(key(a.email)));
  const wanted = usable(fromSelf ? parent.to : author, self);
  const to = (wanted.length > 0 ? wanted : usable(author, new Set())).slice(0, MAX_RECIPIENTS);
  const taken = new Set([...self, ...to.map((a) => key(a.email))]);
  const cc = opts.all ? usable([...parent.to, ...parent.cc], taken).slice(0, MAX_RECIPIENTS) : [];
  const who = oneLine(parent.from[0]?.name ?? parent.from[0]?.email ?? '');
  const quote = parent.text
    .slice(0, MAX_QUOTE_LENGTH)
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`.trimEnd()))
    .join('\n');
  return {
    draft: {
      ...identityFor(parent, identities),
      to,
      cc,
      bcc: [],
      subject: prefixed('Re:', /^\s*(re|rép|aw)\s*:/i, parent.subject),
      text: `\n\n${WORDS[opts.locale].wrote(dateText(parent.date, opts), who)}\n${quote}\n`,
      attachments: [],
      inReplyTo: parent.id,
    },
    headers: threadOf(parent),
  };
}

export function forwardOf(
  parent: ParentMessage,
  identities: readonly { id: string; email: string }[],
  opts: PrefillOptions,
): PreparedDraft {
  const words = WORDS[opts.locale];
  const show = (list: readonly Address[]) =>
    list
      .map(({ name, email }) =>
        oneLine(name === null || name === '' ? email : `${name} <${email}>`),
      )
      .join(', ');
  return {
    ...identityFor(parent, identities),
    to: [],
    cc: [],
    bcc: [],
    subject: prefixed('Fwd:', /^\s*(fwd?|tr)\s*:/i, parent.subject),
    text: [
      '',
      '',
      words.forwarded,
      `${words.from} ${show(parent.from)}`,
      `${words.date} ${dateText(parent.date, opts)}`,
      `${words.subject} ${oneLine(parent.subject)}`,
      `${words.to} ${show(parent.to)}`,
      ...(parent.cc.length === 0 ? [] : [`${words.cc} ${show(parent.cc)}`]),
      '',
      parent.text.slice(0, MAX_TEXT_LENGTH / 2),
    ].join('\n'),
    attachments: parent.attachments.slice(0, MAX_ATTACHMENTS).map((part) => ({
      blobId: part.blobId,
      name: oneLine(part.name).slice(0, 255),
      type: /^[\w.+-]+\/[\w.+-]+$/.test(part.type) ? part.type : 'application/octet-stream',
      size: part.size,
    })),
  };
}
