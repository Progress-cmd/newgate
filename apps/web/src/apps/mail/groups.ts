// Ce que porte une ligne de la liste (D-108) : un message, ou un échange et ses messages du dossier.
import type { ListedMessage } from '../../lib/api.ts';

/** Ce qu'il faut savoir d'un message pour agir dessus, et revenir en arrière. */
export interface Target {
  id: string;
  mailboxIds: readonly string[];
  subject: string;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
}

/** Un message, ou les messages d'un échange dans le dossier regardé, du plus récent au plus ancien. */
export type Group = readonly Target[];

/** Ce qu'une ligne représente : un échange, ou un message. */
export const lineId = (item: ListedMessage): string => item.conversation?.id ?? item.id;

/** Messages d'une ligne, avec de quoi agir dessus : ceux de l'échange dans ce dossier, ou lui seul. */
export const groupOf = (item: ListedMessage): Group =>
  item.conversation === undefined
    ? [item]
    : item.conversation.members.map((member) => ({ ...member, subject: item.subject }));
