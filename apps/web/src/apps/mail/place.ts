// Où l'on est dans Mail : le dossier ou la recherche, et le message ouvert, lus dans le chemin de la page.
import { type ApiClient, MESSAGE_FILTERS } from '../../lib/api.ts';
import { z } from '../../lib/zod.ts';
import { periodBounds, periodSchema } from '../../shell/filters.ts';

/** À la place d'un dossier : les résultats d'une recherche. */
export const SEARCH = 'search';
/** Longueur acceptée par le serveur (modules/email), pour le texte comme pour une personne. */
export const MAX_SEARCH_LENGTH = 200;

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

const person = z.string().min(1).max(MAX_SEARCH_LENGTH).optional();
const mark = z.literal(true).optional();
const filtersSchema = z.object({
  from: person,
  to: person,
  when: periodSchema.optional(),
  /** Dossier où chercher ; absent : partout, sauf dans la Corbeille et les Indésirables. */
  within: z.string().optional(),
  unread: mark,
  flagged: mark,
  attachment: mark,
});
/** Filtres d'une recherche (D-130) ; dans un dossier, les trois derniers seulement. */
export type MailFilters = z.infer<typeof filtersSchema>;
export type MailFilterKey = keyof MailFilters;

const KEYS = [
  ...(['from', 'to', 'when', 'within'] as const),
  ...MESSAGE_FILTERS,
] satisfies readonly MailFilterKey[];
export const chosenKeys = (filters: MailFilters) => KEYS.filter((k) => filters[k] !== undefined);

export function withoutFilter(filters: MailFilters, key: MailFilterKey): MailFilters {
  const others = { ...filters };
  Reflect.deleteProperty(others, key);
  return others;
}

/** Ce qu'il faut demander au serveur. */
export function listOptions(
  { from, to, when, within, ...marks }: MailFilters,
  now: Date,
): Omit<Parameters<ApiClient['listMessages']>[0], 'q' | 'grouped' | 'cursor'> {
  const filters = MESSAGE_FILTERS.filter((f) => marks[f] === true);
  return {
    ...(within === undefined ? {} : { mailboxId: within }),
    ...(from === undefined ? {} : { from }),
    ...(to === undefined ? {} : { to }),
    ...periodBounds(when, now),
    ...(filters.length === 0 ? {} : { filters }),
  };
}

/** Gardé dans l'état de l'historique : ce qui est cherché ne passe ni par l'adresse, ni par les journaux. */
export interface MailView {
  q: string;
  filters: MailFilters;
  /** Dossier à retrouver en quittant la recherche. */
  back: string | null;
}

export function viewOf(state: unknown): MailView {
  const found = (state as { mailView?: unknown } | null | undefined)?.mailView;
  const { q, filters, back } = (typeof found === 'object' && found !== null ? found : {}) as {
    [K in keyof MailView]?: unknown;
  };
  return {
    q: typeof q === 'string' ? q : '',
    filters: filtersSchema.safeParse(filters).data ?? {},
    back: typeof back === 'string' ? back : null,
  };
}
