// Cas d'usage de l'agenda (D-58, D-65) : Stalwart est la source de vérité, aucun cache ni table.
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import {
  type EventChanges,
  type EventInput,
  type EventView,
  eventPatch,
  isRecurring,
  type Occurrence,
  ReadOnlyRecurrenceError,
  toEventView,
  toJsEvent,
  toOccurrence,
} from '../domain/event.ts';
import { LOCAL_DATE, LOCAL_DATE_TIME, localToUtc, validTimeZone } from '../domain/time.ts';
import { createCalendarGateway } from '../infra/stalwart/calendar-jmap.ts';
import { type CalendarImporter, createCalendarImporter } from './import.ts';

export const CALENDAR_MODULE = 'calendar';

/** Fenêtre d'occurrences au plus (D-65). */
export const MAX_WINDOW_DAYS = 62;
/** Occurrences rendues au plus par fenêtre (`maxObjectsInGet` de Stalwart) ; au-delà, `truncated`. */
export const MAX_OCCURRENCES = 500;

/** Fenêtre vide, mal formée ou de plus de 62 jours. */
export class InvalidWindowError extends Error {
  constructor() {
    super('Fenêtre de dates invalide');
    this.name = 'InvalidWindowError';
  }
}

export interface CalendarView {
  id: string;
  name: string;
  color: string | null;
  isDefault: boolean;
}

export interface OccurrenceQuery {
  /** Date ou heure locale de début, incluse, dans `timeZone`. */
  from: string;
  /** Date ou heure locale de fin, exclue, dans `timeZone`. */
  to: string;
  timeZone: string;
  calendarIds?: readonly string[];
}

export interface CalendarApi extends CalendarImporter {
  listCalendars(ctx: MailContext): Promise<CalendarView[]>;
  listOccurrences(
    ctx: MailContext,
    query: OccurrenceQuery,
  ): Promise<{ items: Occurrence[]; truncated: boolean }>;
  getEvent(ctx: MailContext, id: string): Promise<EventView>;
  /** `created: false` : un événement de même `uid` existait déjà, il est rendu tel quel. */
  createEvent(ctx: MailContext, input: EventInput): Promise<{ event: EventView; created: boolean }>;
  updateEvent(ctx: MailContext, id: string, changes: EventChanges): Promise<EventView>;
  deleteEvent(ctx: MailContext, id: string): Promise<void>;
}

const asLocal = (value: string) => (LOCAL_DATE.test(value) ? `${value}T00:00:00` : value);
const withSeconds = (local: string) => (local.length === 16 ? `${local}:00` : local);

function window(query: OccurrenceQuery): { after: string; before: string; timeZone: string } {
  const timeZone = validTimeZone(query.timeZone);
  const valid = (v: string) => LOCAL_DATE.test(v) || LOCAL_DATE_TIME.test(v);
  if (!valid(query.from) || !valid(query.to)) throw new InvalidWindowError();
  const after = withSeconds(asLocal(query.from));
  const before = withSeconds(asLocal(query.to));
  let span: number;
  try {
    span = localToUtc(before, 'UTC').getTime() - localToUtc(after, 'UTC').getTime();
  } catch {
    throw new InvalidWindowError();
  }
  if (span <= 0 || span > MAX_WINDOW_DAYS * 86_400_000) throw new InvalidWindowError();
  return { after, before, timeZone };
}

/** Comparaison d'heures locales écrites au même format. */
const startOf = (o: Occurrence) => asLocal(o.start);
const endOf = (o: Occurrence) => asLocal(o.end);

export function createCalendarModule(deps: {
  mail: Pick<MailApi, 'jmap' | 'uploadBlob'>;
}): CalendarApi {
  const gateway = createCalendarGateway(deps.mail);
  const importer = createCalendarImporter(deps);

  async function load(ctx: MailContext, id: string) {
    const [js] = await gateway.events(ctx, [id]);
    if (js === undefined) throw new NotFoundError();
    return js;
  }

  async function getEvent(ctx: MailContext, id: string): Promise<EventView> {
    return toEventView(await load(ctx, id));
  }

  return {
    importIcs: (ctx, body, calendarId) => importer.importIcs(ctx, body, calendarId),

    async listCalendars(ctx) {
      const list = await gateway.calendars(ctx);
      return list.map((c) => ({
        id: c.id,
        name: c.name ?? '',
        color: c.color ?? null,
        isDefault: c.isDefault === true,
      }));
    },

    async listOccurrences(ctx, query) {
      const w = window(query);
      const found = await gateway.occurrences(ctx, w, MAX_OCCURRENCES);
      const wanted = query.calendarIds === undefined ? null : new Set(query.calendarIds);
      const items = found
        .map((js) => toOccurrence(js, w.timeZone))
        .filter((o) => wanted === null || wanted.has(o.calendarId))
        // Contrôle de la fenêtre par core, quelle que soit la lecture de Stalwart.
        .filter((o) => startOf(o) < w.before && (endOf(o) > w.after || startOf(o) >= w.after))
        .sort((a, b) =>
          startOf(a) === startOf(b)
            ? a.title.localeCompare(b.title)
            : startOf(a) < startOf(b)
              ? -1
              : 1,
        );
      return { items, truncated: found.length >= MAX_OCCURRENCES };
    },

    getEvent,

    async createEvent(ctx, input) {
      const js = toJsEvent(input);
      const calendars = await gateway.calendars(ctx);
      const target =
        input.calendarId === undefined
          ? (calendars.find((c) => c.isDefault === true) ?? calendars[0])
          : calendars.find((c) => c.id === input.calendarId);
      if (target === undefined) throw new NotFoundError();
      const result = await gateway.set(ctx, {
        create: { e: { ...js, calendarIds: { [target.id]: true } } },
      });
      const created = (result.created as Record<string, { id: string }> | null)?.e;
      if (created !== undefined) return { event: await getEvent(ctx, created.id), created: true };
      if (input.uid !== undefined) {
        // Même UID déjà présent (fait 6) : la requête est rejouée, rien n'est écrasé.
        const existing = await gateway.findByUid(ctx, input.uid);
        if (existing !== undefined) return { event: await getEvent(ctx, existing), created: false };
      }
      throw new StalwartUnavailableError('événement refusé');
    },

    async updateEvent(ctx, id, changes) {
      const js = await load(ctx, id);
      const patch = eventPatch(js, changes);
      if (Object.keys(patch).length === 0) return toEventView(js);
      const result = await gateway.set(ctx, { update: { [id]: patch } });
      const refused = (result.notUpdated as Record<string, { type: string }> | null)?.[id];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw new StalwartUnavailableError('modification refusée');
      return getEvent(ctx, id);
    },

    async deleteEvent(ctx, id) {
      const js = await load(ctx, id);
      if (isRecurring(js)) throw new ReadOnlyRecurrenceError();
      const result = await gateway.set(ctx, { destroy: [id] });
      const refused = (result.notDestroyed as Record<string, { type: string }> | null)?.[id];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw new StalwartUnavailableError('suppression refusée');
    },
  };
}
