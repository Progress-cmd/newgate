// Cas d'usage de l'agenda (D-58, D-65) : Stalwart est la source de vérité, aucun cache ni table.
import { setImmediate } from 'node:timers/promises';
import {
  type MailApi,
  type MailContext,
  NotFoundError,
  refusedWrite,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import {
  type EventChanges,
  type EventInput,
  type EventView,
  eventPatch,
  type JsEvent,
  type Occurrence,
  toEventView,
  toJsEvent,
  toOccurrence,
} from '../domain/event.ts';
import { mergeCalendars } from '../domain/export.ts';
import { type FoundEvent, matchesEvent, searchedText, searchResults } from '../domain/search.ts';
import { LOCAL_DATE, LOCAL_DATE_TIME, localToUtc, validTimeZone } from '../domain/time.ts';
import { createCalendarGateway } from '../infra/stalwart/calendar-jmap.ts';
import { type CalendarImporter, createCalendarImporter } from './import.ts';
import { type CalendarInvitations, createInvitations } from './invitations.ts';

export const CALENDAR_MODULE = 'calendar';

/** Fenêtre d'occurrences au plus (D-65). */
export const MAX_WINDOW_DAYS = 62;
/** Occurrences rendues au plus par fenêtre (`maxObjectsInGet` de Stalwart) ; au-delà, `truncated`. */
export const MAX_OCCURRENCES = 500;

/** Événements lus au plus par une recherche, les plus récents ; et trouvés au plus (D-133). */
const MAX_SEARCHED = 5000;
export const MAX_FOUND = 100;
/** Texte comparé et lectures faites au plus par une recherche. */
const MAX_COMPARED = 10_000_000;
const MAX_READS = 40;
/** Événements comparés sans rendre la main : `core` répond aux autres entre-temps. */
const COMPARED_AT_ONCE = 25;

/** Essais au plus d'une modification, quand l'agenda change entre la lecture et l'écriture. */
const UPDATE_TURNS = 5;

/** Agendas par compte au plus : la liste est lue entière à chaque page (D-103). */
export const MAX_CALENDARS = 50;

export class TooManyCalendarsError extends Error {
  constructor() {
    super(`${String(MAX_CALENDARS)} agendas au plus`);
    this.name = 'TooManyCalendarsError';
  }
}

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

/** Nom et couleur d'un agenda ; la couleur est hexadécimale, comme celle qu'écrivent les autres logiciels. */
export interface CalendarInput {
  name: string;
  color: string | null;
}

export interface OccurrenceQuery {
  /** Date ou heure locale de début, incluse, dans `timeZone`. */
  from: string;
  /** Date ou heure locale de fin, exclue, dans `timeZone`. */
  to: string;
  timeZone: string;
  calendarIds?: readonly string[];
}

export interface CalendarApi extends CalendarImporter, CalendarInvitations {
  listCalendars(ctx: MailContext): Promise<CalendarView[]>;
  createCalendar(ctx: MailContext, input: CalendarInput): Promise<CalendarView>;
  updateCalendar(
    ctx: MailContext,
    id: string,
    changes: Partial<CalendarInput>,
  ): Promise<CalendarView>;
  /** L'agenda entier en iCalendar ; DuplicateCalendarError si un autre a le même nom et la même couleur. */
  exportIcs(ctx: MailContext, id: string): Promise<string>;
  listOccurrences(
    ctx: MailContext,
    query: OccurrenceQuery,
  ): Promise<{ items: Occurrence[]; truncated: boolean }>;
  /** Une série compte une fois ; `truncated` : tout n'a pas été lu, ou pas été rendu. */
  searchEvents(
    ctx: MailContext,
    query: { query: string; timeZone: string },
  ): Promise<{ items: FoundEvent[]; truncated: boolean }>;
  getEvent(ctx: MailContext, id: string): Promise<EventView>;
  /** `created: false` : un événement de même `uid` existait déjà, il est rendu tel quel. */
  createEvent(ctx: MailContext, input: EventInput): Promise<{ event: EventView; created: boolean }>;
  /** Par l'identifiant d'une occurrence, cette date seulement ; par celui de la série, toute la série (D-134). */
  updateEvent(ctx: MailContext, id: string, changes: EventChanges): Promise<EventView>;
  /** Même choix : une date, ou toute la série. */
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
  mail: Pick<
    MailApi,
    'jmap' | 'uploadBlob' | 'createCalendar' | 'updateCalendar' | 'readCalendar' | 'listIdentities'
  >;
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

  async function listCalendars(ctx: MailContext): Promise<CalendarView[]> {
    const list = await gateway.calendars(ctx);
    return list.map((c) => ({
      id: c.id,
      name: c.name ?? '',
      color: c.color ?? null,
      isDefault: c.isDefault === true,
    }));
  }

  async function getCalendar(ctx: MailContext, id: string): Promise<CalendarView> {
    const found = (await listCalendars(ctx)).find((c) => c.id === id);
    if (found === undefined) throw new NotFoundError();
    return found;
  }

  async function listOccurrences(
    ctx: MailContext,
    query: OccurrenceQuery,
  ): Promise<{ items: Occurrence[]; truncated: boolean }> {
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
  }

  const searches = new Map<string, Promise<void>>();

  /** `whole` : tout a été comparé. */
  async function findEvents(
    ctx: MailContext,
    query: string,
  ): Promise<{ found: JsEvent[]; whole: boolean }> {
    const found: JsEvent[] = [];
    let [seen, compared, reads] = [0, 0, 0];
    for await (const batch of gateway.search(ctx, MAX_SEARCHED)) {
      reads += 1;
      for (const [i, js] of batch.entries()) {
        if (i % COMPARED_AT_ONCE === 0) await setImmediate();
        compared += searchedText(js).length;
        if (compared > MAX_COMPARED) return { found, whole: false };
        // La description ne sert plus : ne pas la garder pour chaque résultat.
        if (matchesEvent(js, query)) found.push({ ...js, description: null });
      }
      seen += batch.length;
      if (reads >= MAX_READS) return { found, whole: false };
    }
    return { found, whole: seen < MAX_SEARCHED };
  }

  async function deleteEvent(ctx: MailContext, id: string): Promise<void> {
    await load(ctx, id);
    const result = await gateway.set(ctx, { destroy: [id] });
    const refused = (result.notDestroyed as Record<string, { type: string }> | null)?.[id];
    if (refused?.type === 'notFound') throw new NotFoundError();
    if (refused !== undefined) throw new StalwartUnavailableError('suppression refusée');
  }

  return {
    ...createInvitations({ gateway, mail: deps.mail, listOccurrences, remove: deleteEvent }),

    listCalendars,

    async createCalendar(ctx, input) {
      const before = await listCalendars(ctx);
      if (before.length >= MAX_CALENDARS) throw new TooManyCalendarsError();
      await deps.mail.createCalendar(ctx, input);
      // CalDAV ne rend pas l'identifiant JMAP : c'est l'agenda qui n'était pas là.
      const created = (await listCalendars(ctx)).find(
        (c) => c.name === input.name && !before.some((b) => b.id === c.id),
      );
      if (created === undefined) throw new StalwartUnavailableError('agenda créé introuvable');
      return created;
    },

    async updateCalendar(ctx, id, changes) {
      await deps.mail.updateCalendar(ctx, await getCalendar(ctx, id), changes);
      return getCalendar(ctx, id);
    },

    async exportIcs(ctx, id) {
      const calendar = await getCalendar(ctx, id);
      const objects = await deps.mail.readCalendar(ctx, calendar);
      try {
        return mergeCalendars(calendar.name, objects);
      } catch (error) {
        throw new StalwartUnavailableError('objet iCalendar illisible', { cause: error });
      }
    },

    importIcs: (ctx, body, calendarId) => importer.importIcs(ctx, body, calendarId),

    listOccurrences,

    async searchEvents(ctx, { query, timeZone }) {
      const zone = validTimeZone(timeZone);
      // L'une après l'autre pour une même personne : ses frappes ne se cumulent pas.
      const before = searches.get(ctx.userId) ?? Promise.resolve();
      const mine = before.then(() => findEvents(ctx, query));
      const settled = mine.then(
        () => undefined,
        () => undefined,
      );
      searches.set(ctx.userId, settled);
      try {
        const { found, whole } = await mine;
        return {
          items: searchResults(found, zone, new Date(), MAX_FOUND),
          truncated: !whole || found.length > MAX_FOUND,
        };
      } finally {
        if (searches.get(ctx.userId) === settled) searches.delete(ctx.userId);
      }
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
      throw refusedWrite(
        (result.notCreated as Record<string, { type: string }> | null | undefined)?.e?.type,
        'événement refusé',
      );
    },

    async updateEvent(ctx, id, changes) {
      // Le téléphone écrit aussi : les dates d'une série changée ici partent toujours de ce qui vient d'être lu.
      let result: Record<string, unknown> | null = null;
      for (let turn = 0; result === null; turn += 1) {
        if (turn === UPDATE_TURNS) throw new StalwartUnavailableError('agenda sans cesse modifié');
        const { event, state } = await gateway.snapshot(ctx, id);
        if (event === undefined) throw new NotFoundError();
        const patch = eventPatch(event, changes);
        if (Object.keys(patch).length === 0) return toEventView(event);
        result = await gateway.setUnchanged(ctx, state, { update: { [id]: patch } });
      }
      const refused = (result.notUpdated as Record<string, { type: string }> | null)?.[id];
      if (refused?.type === 'notFound') throw new NotFoundError();
      if (refused !== undefined) throw refusedWrite(refused.type, 'modification refusée');
      return getEvent(ctx, id);
    },

    deleteEvent,
  };
}
