// Appels JMAP Calendars, toujours par le module mail (jeton dérivé de portée `calendars`, compte de
// l'utilisateur posé par mail). Rien ici ne choisit un compte.
import {
  CAPABILITIES,
  type JmapCallOptions,
  type MailApi,
  type MailContext,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { JsEvent } from '../../domain/event.ts';

const USING = [CAPABILITIES.core, CAPABILITIES.calendars];

type Args = Record<string, unknown>;

export interface JsCalendar {
  id: string;
  name?: string;
  color?: string | null;
  isDefault?: boolean;
}

/** Propriétés lues pour afficher une occurrence. */
export const OCCURRENCE_PROPERTIES = [
  'id',
  'baseEventId',
  'recurrenceId',
  'title',
  'start',
  'duration',
  'timeZone',
  'showWithoutTime',
  'calendarIds',
  'recurrenceRule',
  'recurrenceRules',
  'recurrenceOverrides',
];

/** Propriétés lues pour chercher un événement et le montrer. */
const SEARCH_PROPERTIES = [...OCCURRENCE_PROPERTIES, 'locations', 'description'];
/** Objets d'une lecture au plus (`maxObjectsInGet` de Stalwart). */
const GET_CHUNK = 500;

export interface CalendarGateway {
  calendars(ctx: MailContext): Promise<JsCalendar[]>;
  /** Événements par identifiant (toutes leurs propriétés si `properties` est absent). */
  events(ctx: MailContext, ids: string[], properties?: string[]): Promise<JsEvent[]>;
  /** Un événement, ses exceptions avec ce que d'autres logiciels y ont mis, et l'état à rendre à `set`. */
  snapshot(ctx: MailContext, id: string): Promise<{ event: JsEvent | undefined; state: string }>;
  /** Occurrences d'une fenêtre (heures locales du fuseau donné), récurrences dépliées par Stalwart. */
  occurrences(
    ctx: MailContext,
    window: { after: string; before: string; timeZone: string },
    limit: number,
  ): Promise<JsEvent[]>;
  /**
   * Tous les événements par lots, chaque série une fois, le début le plus tardif d'abord. Un lot trop gros pour une
   * réponse est relu en deux ; un lot vide compte cette lecture perdue.
   */
  search(ctx: MailContext, limit: number): AsyncIterable<JsEvent[]>;
  findByUid(ctx: MailContext, uid: string): Promise<string | undefined>;
  set(ctx: MailContext, args: Args, opts?: JmapCallOptions): Promise<Args>;
  /** Écrit si rien n'a changé depuis cet état ; sinon `null`, et rien n'est écrit. */
  setUnchanged(ctx: MailContext, state: string, args: Args): Promise<Args | null>;
  /** Objets JSCalendar d'un blob iCalendar ; `null` s'il n'est pas lisible (notParsable). */
  parse(ctx: MailContext, blobId: string, opts?: JmapCallOptions): Promise<Args[] | null>;
}

/** Arguments de la réponse attendue ; une erreur JMAP devient StalwartUnavailableError. */
function responseOf(methodResponses: unknown[], index: number, name: string): Args {
  const response = methodResponses[index] as [string, Args, string] | undefined;
  if (response?.[0] !== name) {
    throw new StalwartUnavailableError(`réponse ${response?.[0] ?? 'absente'} à ${name}`);
  }
  return response[1];
}

export function createCalendarGateway(mail: Pick<MailApi, 'jmap'>): CalendarGateway {
  const call = async (ctx: MailContext, calls: unknown[], opts?: JmapCallOptions) =>
    (await mail.jmap(ctx, 'calendars', USING, calls, opts)).methodResponses;

  async function events(ctx: MailContext, ids: string[], properties?: string[]) {
    const responses = await call(ctx, [
      ['CalendarEvent/get', { ids, ...(properties === undefined ? {} : { properties }) }, 'g'],
    ]);
    return responseOf(responses, 0, 'CalendarEvent/get').list as JsEvent[];
  }

  return {
    async calendars(ctx) {
      const responses = await call(ctx, [
        ['Calendar/get', { ids: null, properties: ['id', 'name', 'color', 'isDefault'] }, 'c'],
      ]);
      return responseOf(responses, 0, 'Calendar/get').list as JsCalendar[];
    },

    events,

    async snapshot(ctx, id) {
      const responses = await call(ctx, [
        ['CalendarEvent/get', { ids: [id] }, 'g'],
        // `iCalendar` n'est rendu que sur demande (fait 63).
        ['CalendarEvent/get', { ids: [id], properties: ['recurrenceOverrides', 'iCalendar'] }, 'o'],
      ]);
      const [whole, dates] = [0, 1].map((i) => responseOf(responses, i, 'CalendarEvent/get'));
      const [event] = (whole?.list ?? []) as JsEvent[];
      const [{ recurrenceOverrides = null } = {}] = (dates?.list ?? []) as Partial<JsEvent>[];
      return {
        event: event === undefined ? undefined : { ...event, recurrenceOverrides },
        // Le plus ancien des deux : une écriture entre-temps se verra.
        state: String(whole?.state),
      };
    },

    async *search(ctx, limit) {
      const responses = await call(ctx, [
        ['CalendarEvent/query', { sort: [{ property: 'start', isAscending: false }], limit }, 'q'],
      ]);
      const ids = responseOf(responses, 0, 'CalendarEvent/query').ids as string[];
      const left: string[][] = [];
      for (let i = 0; i < ids.length; i += GET_CHUNK) left.push(ids.slice(i, i + GET_CHUNK));
      for (let chunk = left.shift(); chunk !== undefined; chunk = left.shift()) {
        try {
          yield await events(ctx, chunk, SEARCH_PROPERTIES);
        } catch (error) {
          if (!(error instanceof StalwartResponseTooLargeError)) throw error;
          const half = Math.ceil(chunk.length / 2);
          // Un seul événement trop gros à lui seul est passé.
          if (chunk.length > 1) left.unshift(chunk.slice(0, half), chunk.slice(half));
          yield [];
        }
      }
    },

    async occurrences(ctx, window, limit) {
      const responses = await call(ctx, [
        [
          'CalendarEvent/query',
          {
            filter: { after: window.after, before: window.before },
            expandRecurrences: true,
            timeZone: window.timeZone,
            limit,
          },
          'q',
        ],
        [
          'CalendarEvent/get',
          {
            '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' },
            properties: OCCURRENCE_PROPERTIES,
          },
          'g',
        ],
      ]);
      responseOf(responses, 0, 'CalendarEvent/query');
      return responseOf(responses, 1, 'CalendarEvent/get').list as JsEvent[];
    },

    async findByUid(ctx, uid) {
      const responses = await call(ctx, [
        ['CalendarEvent/query', { filter: { uid }, limit: 1 }, 'q'],
      ]);
      return (responseOf(responses, 0, 'CalendarEvent/query').ids as string[])[0];
    },

    async set(ctx, args, opts) {
      const responses = await call(
        ctx,
        [['CalendarEvent/set', { ...args, sendSchedulingMessages: false }, 's']],
        opts,
      );
      return responseOf(responses, 0, 'CalendarEvent/set');
    },

    async setUnchanged(ctx, state, args) {
      const responses = await call(ctx, [
        ['CalendarEvent/set', { ...args, ifInState: state, sendSchedulingMessages: false }, 's'],
      ]);
      const [name, error] = responses[0] as [string, { type?: unknown }];
      if (name === 'error' && error.type === 'stateMismatch') return null;
      return responseOf(responses, 0, 'CalendarEvent/set');
    },

    async parse(ctx, blobId, opts) {
      const responses = await call(
        ctx,
        [['CalendarEvent/parse', { blobIds: [blobId] }, 'p']],
        opts,
      );
      const args = responseOf(responses, 0, 'CalendarEvent/parse');
      const parsed = (args.parsed as Record<string, Args[]> | null | undefined)?.[blobId];
      return parsed ?? null;
    },
  };
}
