// Invitations reçues (D-110) : le fichier que lira l'agenda, et la réponse à l'organisateur. Rien ne part
// sans un appel explicite, et le destinataire vient du message gardé par Stalwart, jamais de l'appelant.
import { randomUUID } from 'node:crypto';
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import { messageId, threadOf } from '../domain/compose.ts';
import { InvitationNotAnswerableError } from '../domain/errors.ts';
import {
  ANSWERS,
  type InvitationAnswer,
  type InvitationFile,
  readInvitationFile,
  replyFile,
  replyWords,
} from '../domain/invitation.ts';
import {
  type Address,
  addresses,
  type JmapEmail,
  type JmapMailbox,
  type JmapPart,
  mailboxesOf,
} from '../domain/views.ts';
import { type Args, type EmailGateway, succeeded } from '../infra/email-jmap.ts';
import type { EmailContext } from './context.ts';

/** Fichier d'invitation lu au plus ; au-delà, il reste une pièce jointe. */
const MAX_FILE_BYTES = 2 ** 20;
const PROPERTIES = [
  'id',
  'mailboxIds',
  'keywords',
  'attachments',
  'messageId',
  'inReplyTo',
  'references',
];
/** Dernière réponse envoyée, gardée sur le message : Stalwart reste la seule source (D-76). */
const keywordOf = (answer: InvitationAnswer) => `newgate-rsvp-${answer}`;

export interface ReceivedInvitation {
  /** Fichier iCalendar, à faire lire par l'agenda. */
  ics: string;
  organizer: Address | null;
  /** Mon adresse invitée, d'où part la réponse ; null si l'on ne peut pas répondre. */
  answerAs: string | null;
  /** Dernière réponse partie d'ici. */
  answer: InvitationAnswer | null;
}

export interface InvitationsApi {
  /** Invitation portée par un message, ou null : aucune, illisible, trop lourde, ou en indésirables. */
  getInvitation(ctx: EmailContext, id: string): Promise<ReceivedInvitation | null>;
  /** Répond à l'organisateur ; la même réponse ne part pas deux fois de suite. */
  answerInvitation(ctx: EmailContext, id: string, answer: InvitationAnswer): Promise<void>;
}

const TYPES = ['text/calendar', 'application/ics'];

/** La partie que l'expéditeur destine aux agendas, avant la pièce jointe du même fichier. */
function filePart(email: JmapEmail): JmapPart | undefined {
  const parts = (email.attachments ?? []).slice(0, 100);
  return TYPES.map((type) => parts.find((p) => p.type?.toLowerCase() === type)).find(Boolean);
}

function decode(bytes: ArrayBuffer, charset: string | null | undefined): string {
  try {
    return new TextDecoder(charset ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

export function createInvitations(deps: {
  gateway: EmailGateway;
  mail: Pick<MailApi, 'downloadBlob' | 'listIdentities'>;
  readMailboxes: (ctx: MailContext) => Promise<JmapMailbox[]>;
  store: (ctx: EmailContext, email: Args) => Promise<string>;
  submit: (ctx: EmailContext, emailId: string, identityId: string) => Promise<unknown>;
  update: (ctx: MailContext, id: string, patch: Args) => Promise<void>;
  destroy: (ctx: MailContext, ids: string[]) => Promise<unknown>;
  /** Ouvre un message à son tour : une place à la fois ou presque par personne. */
  opening: <T>(ctx: MailContext, task: () => Promise<T>) => Promise<T>;
  exclusively: <T>(ctx: MailContext, id: string, task: () => Promise<T>) => Promise<T>;
}): InvitationsApi {
  const { gateway, mail } = deps;

  async function read(ctx: EmailContext, rawId: string) {
    const id = messageId.safeParse(rawId);
    if (!id.success) throw new NotFoundError();
    const result = await gateway.call(ctx, [
      ['Email/get', { ids: [id.data], properties: PROPERTIES }, 'g'],
    ]);
    const [email] = succeeded(result('g')).list as JmapEmail[];
    if (email === undefined) throw new NotFoundError();
    const part = filePart(email);
    if (typeof part?.blobId !== 'string' || (part.size ?? Infinity) > MAX_FILE_BYTES) return null;
    // Répondre à un indésirable confirmerait l'adresse à son auteur.
    const junk = (await deps.readMailboxes(ctx)).find((box) => box.role === 'junk')?.id;
    if (junk !== undefined && mailboxesOf(email).includes(junk)) return null;

    const { body } = await mail.downloadBlob(ctx, 'mail', part.blobId);
    const ics = decode(await new Response(body).arrayBuffer(), part.charset);
    const file = readInvitationFile(ics);
    if (file === null) return null;
    return { email, ics, file, identity: await identityFor(ctx, file) };
  }

  /** Celle de mes adresses qui est invitée, si une réponse a un sens. */
  async function identityFor(ctx: EmailContext, file: InvitationFile) {
    const { method, organizer, single, attendees } = file;
    if (method !== 'REQUEST' || organizer === null || single) return undefined;
    const mine = await mail.listIdentities(ctx);
    const is = (a: string) => (i: { email: string }) => i.email.toLowerCase() === a.toLowerCase();
    if (mine.some(is(organizer.email))) return undefined;
    return attendees.map((attendee) => mine.find(is(attendee))).find((i) => i !== undefined);
  }

  const answerOf = (email: JmapEmail) =>
    ANSWERS.find((answer) => email.keywords?.[keywordOf(answer)] === true) ?? null;

  return {
    async getInvitation(ctx, id) {
      const found = await deps.opening(ctx, () => read(ctx, id));
      if (found === null) return null;
      const { email, ics, file, identity } = found;
      return {
        ics,
        organizer: file.organizer === null ? null : (addresses([file.organizer])[0] ?? null),
        answerAs: identity?.email ?? null,
        answer: answerOf(email),
      };
    },

    async answerInvitation(ctx, id, answer) {
      await deps.exclusively(ctx, id, async () => {
        const found = await read(ctx, id);
        const organizer = found?.file.organizer ?? null;
        if (found?.identity === undefined || organizer === null) {
          throw new InvitationNotAnswerableError();
        }
        const { email, file, identity } = found;
        if (answerOf(email) === answer) return;
        const { subject, text } = replyWords(answer, ctx.locale, ctx.displayName, file.title);
        const thread = threadOf({
          inReplyTo: email.inReplyTo ?? [],
          references: email.references ?? [],
          messageId: email.messageId?.[0] ?? null,
        });
        const domain = identity.email.slice(identity.email.lastIndexOf('@') + 1);
        const reply = await deps.store(ctx, {
          from: [{ name: ctx.displayName, email: identity.email }],
          to: [organizer],
          subject,
          messageId: [`${randomUUID()}@${domain}`],
          ...(thread.inReplyTo.length === 0 ? {} : thread),
          bodyValues: {
            text: { value: text },
            file: {
              value: replyFile(
                { ...file, organizer },
                {
                  as: identity.email,
                  name: ctx.displayName,
                  answer,
                  now: new Date(),
                },
              ),
            },
          },
          // La méthode dans le type, à côté du texte : c'est là que les agendas la cherchent (fait 55).
          bodyStructure: {
            type: 'multipart/alternative',
            subParts: [
              { partId: 'text', type: 'text/plain' },
              { partId: 'file', type: 'text/calendar; method=REPLY' },
            ],
          },
        });
        try {
          await deps.submit(ctx, reply, identity.id);
        } catch (error) {
          // Refusée : pas de brouillon qui traîne. Après une panne, on ne sait pas si elle est partie.
          if (!(error instanceof StalwartUnavailableError)) await deps.destroy(ctx, [reply]);
          throw error;
        }
        // La réponse est partie : une marque manquante n'est pas un échec, qui la ferait renvoyer.
        const marks = Object.fromEntries(
          ANSWERS.map((one) => [`keywords/${keywordOf(one)}`, one === answer ? true : null]),
        );
        await deps
          .update(ctx, email.id, { ...marks, 'keywords/$answered': true })
          .catch(() => undefined);
      });
    },
  };
}
