// Échanges d'un dossier (D-108) : Stalwart tient les fils, dans tous les dossiers, corbeille comprise ; ici on
// garde ce qui se montre, et on borne ce qui se lit.
import { type MailContext, NotFoundError } from '@newgate/module-mail';
import {
  type Conversation,
  type ConversationMessage,
  inConversation,
  type JmapEmail,
  type JmapMailbox,
  toConversation,
  toConversationMessage,
} from '../domain/views.ts';
import { type createEmailGateway, succeeded } from '../infra/email-jmap.ts';

/** Messages d'un échange lus à la fois : une ligne de la liste, ou une page de l'échange ouvert. */
const MAX_MESSAGES = 100;
/** Messages lus par appel (`maxObjectsInGet` de Stalwart). */
const GET_CHUNK = 500;
/** Lectures, au plus, pour remplir une page quand presque tout l'échange est à la corbeille. */
const MAX_ROUNDS = 5;

/** De quoi résumer un échange et agir dessus. */
const MEMBER_PROPERTIES = ['id', 'mailboxIds', 'keywords', 'from', 'receivedAt', 'hasAttachment'];

interface JmapThread {
  id: string;
  emailIds: string[];
}

const oldestFirst = (emails: readonly JmapEmail[]) =>
  emails.toSorted((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));

export function createConversations(
  gateway: ReturnType<typeof createEmailGateway>,
  read: {
    /** Messages réduits à ces propriétés, même si leurs en-têtes sont démesurés. */
    light: (
      ctx: MailContext,
      ids: readonly string[],
      properties: readonly string[],
    ) => Promise<JmapEmail[]>;
    /** Résumés, avec ce qui authentifie l'expéditeur. */
    summaries: (ctx: MailContext, ids: readonly string[]) => Promise<JmapEmail[]>;
  },
) {
  return {
    /** L'échange de chacune de ces lignes d'un dossier, par identifiant de fil. */
    async of(
      ctx: MailContext,
      rows: readonly JmapEmail[],
      { boxes, mailboxId }: { boxes: readonly JmapMailbox[]; mailboxId: string },
    ): Promise<Map<string, Conversation>> {
      const heads = new Map(rows.flatMap((m) => (m.threadId ? [[m.threadId, m.id] as const] : [])));
      if (heads.size === 0) return new Map();
      const found = await gateway.call(ctx, [['Thread/get', { ids: [...heads.keys()] }, 't']]);
      const threads = (succeeded(found('t')).list as JmapThread[]).map(({ id, emailIds }) => ({
        id,
        more: emailIds.length > MAX_MESSAGES,
        // La ligne elle-même, toujours : ce qui la suit peut être à la corbeille.
        ids: [...new Set([...emailIds.slice(-MAX_MESSAGES), heads.get(id) ?? ''])].filter(Boolean),
      }));
      const wanted = threads.flatMap(({ ids }) => ids);
      const emails = new Map<string, JmapEmail>();
      for (let at = 0; at < wanted.length; at += GET_CHUNK) {
        const chunk = wanted.slice(at, at + GET_CHUNK);
        for (const email of await read.light(ctx, chunk, MEMBER_PROPERTIES)) {
          emails.set(email.id, email);
        }
      }
      return new Map(
        threads.map(({ id, ids, more }) => {
          const shown = ids
            .flatMap((one) => emails.get(one) ?? [])
            .filter((email) => inConversation(email, boxes, mailboxId));
          return [id, toConversation(id, oldestFirst(shown), more, boxes, mailboxId)];
        }),
      );
    },

    /**
     * Une page de l'échange d'un message : la fin et lui, ou ce qui précède `before`. `mailboxId` : dossier
     * regardé, dont tout est montré, puisqu'une action le toucherait.
     */
    async read(
      ctx: MailContext,
      id: string,
      boxes: readonly JmapMailbox[],
      { mailboxId, before }: { mailboxId?: string; before?: string },
    ): Promise<{ items: ConversationMessage[]; older: string | null }> {
      const result = await gateway.call(ctx, [
        ['Email/get', { ids: [id], properties: ['threadId'] }, 'e'],
        [
          'Thread/get',
          { '#ids': { resultOf: 'e', name: 'Email/get', path: '/list/*/threadId' } },
          't',
        ],
      ]);
      if ((succeeded(result('e')).list as unknown[]).length === 0) throw new NotFoundError();
      const [thread] = succeeded(result('t')).list as JmapThread[];
      if (thread === undefined) throw new NotFoundError();
      let end = before === undefined ? thread.emailIds.length : thread.emailIds.indexOf(before);
      if (end === -1) throw new NotFoundError();
      let shown: JmapEmail[] = [];
      for (let round = 0; round < MAX_ROUNDS && end > 0 && shown.length < MAX_MESSAGES; round++) {
        // Ce qui manque seulement : la page ne dépasse jamais sa borne.
        const start = Math.max(0, end - (MAX_MESSAGES - shown.length));
        const page = await read.summaries(ctx, thread.emailIds.slice(start, end));
        shown = [
          ...page.filter((m) => m.id === id || inConversation(m, boxes, mailboxId)),
          ...shown,
        ];
        end = start;
      }
      // Trop ancien pour la première page : il est montré quand même, c'est lui qu'on a ouvert.
      if (before === undefined && !shown.some((m) => m.id === id)) {
        shown = [...(await read.summaries(ctx, [id])), ...shown];
      }
      return {
        items: oldestFirst(shown).map((email) => toConversationMessage(email, boxes)),
        older: end > 0 ? (thread.emailIds[end] ?? null) : null,
      };
    },
  };
}
