// Ranger un message qui peut être dans plusieurs dossiers (D-106) : il ne quitte que celui d'où on le voit.
import type { ApiClient, Mailbox } from '../../lib/api.ts';

interface Filed {
  mailboxIds: readonly string[];
}

/** La Corbeille et les Indésirables prennent le message entier. */
const takesAll = (box: Mailbox) => box.role === 'trash' || box.role === 'junk';

/** Dossier où montrer un message : celui qu'on regarde, sinon le premier hors Corbeille et Indésirables. */
export function shownIn(
  message: Filed,
  folder: string | undefined,
  boxes: readonly Mailbox[],
): Mailbox | undefined {
  const own = boxes.filter((box) => message.mailboxIds.includes(box.id));
  return own.find((box) => box.id === folder) ?? own.find((box) => !takesAll(box)) ?? own[0];
}

/** Visible dans les recherches, qui passent la Corbeille et les Indésirables. */
export const searchable = (message: Filed, boxes: readonly Mailbox[]): boolean =>
  message.mailboxIds.some((id) => !boxes.some((box) => box.id === id && takesAll(box)));

/**
 * Dossiers d'un message une fois rangé dans `to`, et la demande à faire ; null si rien ne change.
 * Vu d'une recherche (`folder` absent), il quitte la boîte de réception, sinon son seul dossier ; avec
 * plusieurs dossiers et aucun à quitter plutôt qu'un autre, `to` s'ajoute.
 */
export function filed(
  message: Filed,
  to: Mailbox,
  folder: string | undefined,
  boxes: readonly Mailbox[],
): { mailboxIds: string[]; changes: Parameters<ApiClient['updateMessage']>[1] } | null {
  const now = message.mailboxIds;
  if (folder === to.id && now.includes(to.id)) return null;
  if (takesAll(to)) {
    return now.length === 1 && now[0] === to.id
      ? null
      : { mailboxIds: [to.id], changes: { mailboxId: to.id } };
  }
  const kept = now.filter((id) => !boxes.some((box) => box.id === id && takesAll(box)));
  const inbox = boxes.find((box) => box.role === 'inbox')?.id;
  const from =
    now.find((id) => id === folder) ??
    now.find((id) => id === inbox) ??
    (now.length === 1 ? now[0] : undefined);
  const mailboxIds = [...kept.filter((id) => id !== from && id !== to.id), to.id];
  if (mailboxIds.length === now.length && mailboxIds.every((id) => now.includes(id))) return null;
  return {
    mailboxIds,
    changes: from === undefined ? { mailboxIds } : { mailboxId: to.id, from },
  };
}
