// Où l'on est dans Mail : le dossier ou la recherche, et le message ouvert, lus dans le chemin de la page.
import { MESSAGE_FILTERS, type MessageFilter } from '../../lib/api.ts';

/** À la place d'un dossier : les résultats d'une recherche. */
export const SEARCH = 'search';

export interface MailPlace {
  /** Absent : la boîte de réception. */
  mailboxId: string | undefined;
  search: boolean;
  messageId: string | undefined;
}

export function placeOf(pathname: string): MailPlace {
  const [, , folder = '', message = ''] = pathname.split('/');
  const search = folder === SEARCH;
  return {
    mailboxId: folder === '' || search ? undefined : decodeURIComponent(folder),
    search,
    messageId: message === '' ? undefined : decodeURIComponent(message),
  };
}

/** Gardé dans l'état de l'historique : le texte cherché ne passe ni par l'adresse, ni par les journaux. */
export interface MailView {
  q: string;
  filter: MessageFilter | null;
  /** Dossier à retrouver en quittant la recherche. */
  back: string | null;
}

export function viewOf(state: unknown): MailView {
  const found = (state as { mailView?: unknown } | undefined)?.mailView;
  const { q, filter, back } = (typeof found === 'object' && found !== null ? found : {}) as {
    [K in keyof MailView]?: unknown;
  };
  return {
    q: typeof q === 'string' ? q : '',
    filter: MESSAGE_FILTERS.find((f) => f === filter) ?? null,
    back: typeof back === 'string' ? back : null,
  };
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    mailView?: MailView;
    /** Message ouvert depuis la liste : le fermer revient en arrière, sans allonger l'historique. */
    mailFromList?: boolean;
  }
}
