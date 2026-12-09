// Appels JMAP Calendars, toujours par le module mail (jeton dérivé de portée `calendars`, compte de
// l'utilisateur posé par mail). Rien ici ne choisit un compte.
import {
  CAPABILITIES,
  type JmapCallOptions,
  type MailApi,
  type MailContext,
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

export interface CalendarGateway {
  calendars(ctx: MailContext): Promise<JsCalendar[]>;
  /** Événements par identifiant (toutes leurs propriétés si `properties` est absent). */
  events(ctx: MailContext, ids: string[], properties?: string[]): Promise<JsEvent[]>;
  /** Occurrences d'une fenêtre (heures locales du fuseau donné), récurrences dépliées par Stalwart. */
  occurrences(
    ctx: MailContext,
    window: { after: string; before: string; timeZone: string },
    limit: number,
  ): Promise<JsEvent[]>;
  findByUid(ctx: MailContext, uid: string): Promise<string | undefined>;
  set(ctx: MailContext, args: Args, opts?: JmapCallOptions): Promise<Args>;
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

  return {
    async calendars(ctx) {
      const responses = await call(ctx, [
        ['Calendar/get', { ids: null, properties: ['id', 'name', 'color', 'isDefault'] }, 'c'],
      ]);
      return responseOf(responses, 0, 'Calendar/get').list as JsCalendar[];
    },

    async events(ctx, ids, properties) {
      const responses = await call(ctx, [
        ['CalendarEvent/get', { ids, ...(properties === undefined ? {} : { properties }) }, 'g'],
      ]);
      return responseOf(responses, 0, 'CalendarEvent/get').list as JsEvent[];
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
