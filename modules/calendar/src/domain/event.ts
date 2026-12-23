// Événements : saisie de l'API NewGate, correspondance avec JSCalendar (Stalwart) et correctif
// minimal (D-58, D-65). L'API expose `{ allDay, start, end, timeZone }` avec une fin exclusive.
import { z } from 'zod';
import {
  addDays,
  type Duration,
  daysBetween,
  formatDuration,
  InvalidTimeZoneError,
  LOCAL_DATE,
  LOCAL_DATE_TIME,
  localToUtc,
  NonexistentLocalTimeError,
  parseDuration,
  shiftLocal,
  utcToLocal,
  validTimeZone,
} from './time.ts';

/** Fin avant le début, ou égale. */
export class EndBeforeStartError extends Error {
  constructor() {
    super('La fin doit suivre le début');
    this.name = 'EndBeforeStartError';
  }
}

/** Ce qui ne se change pas ici : une seule occurrence, ou les dates d'une série écrite ailleurs (D-103). */
export class ReadOnlyRecurrenceError extends Error {
  constructor() {
    super('Cette partie de la série est en lecture seule');
    this.name = 'ReadOnlyRecurrenceError';
  }
}

/** Événement JSCalendar tel que Stalwart le rend (propriétés inconnues gardées telles quelles). */
export interface JsEvent {
  id: string;
  '@type'?: string;
  uid?: string;
  title?: string;
  description?: string | null;
  start?: string;
  duration?: string;
  timeZone?: string | null;
  showWithoutTime?: boolean;
  calendarIds?: Record<string, boolean>;
  locations?: Record<string, { name?: string; [key: string]: unknown }> | null;
  recurrenceRule?: unknown;
  recurrenceRules?: unknown;
  recurrenceOverrides?: Record<string, unknown> | null;
  baseEventId?: string | null;
  recurrenceId?: string | null;
  [key: string]: unknown;
}

/** Texte d'une ligne : sans caractère de contrôle. */
const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\p{Cc}]*$/u);
/** Texte libre : retours à la ligne et tabulations admis, autres contrôles refusés. */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u);
const localDateTime = z.string().regex(LOCAL_DATE_TIME);
const localDate = z.string().regex(LOCAL_DATE);
const jmapId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const TITLE_MAX = 500;
export const DESCRIPTION_MAX = 10_000;

const fields = {
  title: line(TITLE_MAX).min(1),
  start: z.union([localDateTime, localDate]),
  end: z.union([localDateTime, localDate]),
  allDay: z.boolean(),
  timeZone: z.string().min(1).max(64),
  location: line(TITLE_MAX).nullable(),
  description: text(DESCRIPTION_MAX).nullable(),
};

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;

/** Répétition simple : tous les jours, semaines, mois ou ans, jusqu'à un jour inclus ou sans fin (D-103). */
const recurrence = z
  .object({ frequency: z.enum(FREQUENCIES), until: localDate.nullable() })
  .strict();
export type Recurrence = z.infer<typeof recurrence>;

/** Dates pour une journée entière, heures locales sinon. */
function timingShape(
  v: { allDay?: boolean | undefined; start?: string | undefined; end?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  for (const key of ['start', 'end'] as const) {
    const value = v[key];
    if (value === undefined || v.allDay === undefined) continue;
    if (v.allDay !== LOCAL_DATE.test(value)) {
      ctx.addIssue({ code: 'custom', path: [key], message: 'format' });
    }
  }
}

/** Corps de `POST /calendar/events` ; l'`uid` sert de clé d'idempotence. */
export const eventInput = z
  .object({
    calendarId: jmapId.optional(),
    title: fields.title,
    start: fields.start,
    end: fields.end,
    allDay: fields.allDay,
    timeZone: fields.timeZone,
    location: fields.location.optional(),
    description: fields.description.optional(),
    recurrence: recurrence.nullable().optional(),
    uid: z
      .string()
      .regex(/^[\x21-\x7e]{1,255}$/)
      .optional(),
  })
  .strict()
  .superRefine(timingShape);
export type EventInput = z.infer<typeof eventInput>;

/** Corps de `PATCH /calendar/events/{id}` : seuls les champs présents changent. */
export const eventChanges = z
  .object({
    title: fields.title,
    start: fields.start,
    end: fields.end,
    allDay: fields.allDay,
    timeZone: fields.timeZone,
    location: fields.location,
    description: fields.description,
    recurrence: recurrence.nullable(),
  })
  .partial()
  .strict();
export type EventChanges = z.infer<typeof eventChanges>;

interface Timing {
  start: string;
  end: string;
  allDay: boolean;
  /** `null` : journée entière, ou heure flottante venue d'un autre client. */
  timeZone: string | null;
}

interface JsTiming {
  start: string;
  duration: string;
  timeZone: string | null;
  showWithoutTime: boolean;
}

const withSeconds = (local: string) => (local.length === 16 ? `${local}:00` : local);

/** Vérifie les heures et les traduit en JSCalendar (durée en temps exact). */
function timingToJs(t: Timing): JsTiming {
  if (t.allDay) {
    if (!LOCAL_DATE.test(t.start) || !LOCAL_DATE.test(t.end)) throw new RangeError('format');
    const days = daysBetween(t.start, t.end);
    if (days <= 0) throw new EndBeforeStartError();
    return {
      start: `${t.start}T00:00:00`,
      duration: formatDuration({ days, ms: 0 }),
      timeZone: null,
      showWithoutTime: true,
    };
  }
  if (!LOCAL_DATE_TIME.test(t.start) || !LOCAL_DATE_TIME.test(t.end))
    throw new RangeError('format');
  const start = withSeconds(t.start);
  const end = withSeconds(t.end);
  let ms: number;
  if (t.timeZone === null) {
    ms = localToUtc(end, 'UTC').getTime() - localToUtc(start, 'UTC').getTime();
  } else {
    const zone = validTimeZone(t.timeZone);
    ms = localToUtc(end, zone).getTime() - localToUtc(start, zone).getTime();
  }
  if (ms <= 0) throw new EndBeforeStartError();
  return {
    start,
    duration: formatDuration({ days: 0, ms }),
    timeZone: t.timeZone,
    showWithoutTime: false,
  };
}

/** Règle JSCalendar ; `until` est une heure locale de l'événement, le dernier jour compris. */
function ruleToJs(rule: Recurrence, start: string, allDay: boolean): Record<string, unknown> {
  if (rule.until !== null && daysBetween(start.slice(0, 10), rule.until) < 0) {
    throw new EndBeforeStartError();
  }
  return {
    '@type': 'RecurrenceRule',
    frequency: rule.frequency,
    ...(rule.until === null ? {} : { until: `${rule.until}T${allDay ? '00:00:00' : '23:59:59'}` }),
  };
}

/** Répétition simple d'un événement ; `null` s'il n'en a pas, ou si sa règle dit autre chose. */
function recurrenceOf(js: JsEvent): Recurrence | null {
  const rule = js.recurrenceRule as Record<string, unknown> | null | undefined;
  if (rule == null || js.recurrenceRules != null) return null;
  const { frequency, until, interval, ...rest } = rule;
  const known = FREQUENCIES.find((f) => f === frequency);
  if (known === undefined || (interval !== undefined && interval !== 1)) return null;
  if (Object.entries(rest).some(([key, v]) => key !== '@type' && v != null)) return null;
  if (until == null) return { frequency: known, until: null };
  // Une fin en cours de journée peut exclure l'occurrence de ce jour : elle ne se dit pas en « jusqu'au ».
  if (typeof until !== 'string' || !LOCAL_DATE_TIME.test(until)) return null;
  const last = js.showWithoutTime === true || until.slice(11) >= (js.start ?? '').slice(11);
  return last ? { frequency: known, until: until.slice(0, 10) } : null;
}

const nonEmpty = (v: unknown) => v != null && (typeof v !== 'object' || Object.keys(v).length > 0);

/** Série dont les dates ne se changent pas ici : règle plus riche, ou occurrences déplacées ou retirées. */
const hasFixedDates = (js: JsEvent) =>
  isRecurring(js) && (recurrenceOf(js) === null || nonEmpty(js.recurrenceOverrides));

const isInstance = (js: JsEvent) => js.baseEventId != null || js.recurrenceId != null;

/** Création : propriétés JSCalendar d'un nouvel événement. */
export function toJsEvent(input: EventInput): Record<string, unknown> {
  const timing = timingToJs({
    start: input.start,
    end: input.end,
    allDay: input.allDay,
    timeZone: input.allDay ? null : input.timeZone,
  });
  return {
    '@type': 'Event',
    title: input.title,
    ...timing,
    ...(input.recurrence == null
      ? {}
      : { recurrenceRule: ruleToJs(input.recurrence, timing.start, input.allDay) }),
    ...(input.uid === undefined ? {} : { uid: input.uid }),
    ...(input.location == null || input.location === ''
      ? {}
      : { locations: { l1: { '@type': 'Location', name: input.location } } }),
    ...(input.description == null || input.description === ''
      ? {}
      : { description: input.description }),
  };
}

export function isRecurring(js: JsEvent): boolean {
  return (
    nonEmpty(js.recurrenceRule) ||
    nonEmpty(js.recurrenceRules) ||
    nonEmpty(js.recurrenceOverrides) ||
    isInstance(js)
  );
}

/** Instant d'une heure locale, en tolérant une heure sautée (règle de RFC 5545 : décalage d'avant). */
function lenientUtc(local: string, timeZone: string): number {
  try {
    return localToUtc(local, timeZone).getTime();
  } catch (error) {
    if (!(error instanceof NonexistentLocalTimeError)) throw error;
    const before = localToUtc(shiftLocal(local, { days: 0, ms: -3_600_000 }), timeZone).getTime();
    return before + 3_600_000;
  }
}

interface Span {
  allDay: boolean;
  timeZone: string | null;
  /** Dates (journée entière), heures murales (flottantes), sinon instants. */
  start: string | number;
  end: string | number;
}

function spanOf(js: JsEvent): Span {
  const start = js.start ?? '1970-01-01T00:00:00';
  let duration: Duration;
  try {
    duration = parseDuration(js.duration ?? 'PT0S');
  } catch {
    duration = { days: 0, ms: 0 };
  }
  if (js.showWithoutTime === true) {
    const date = start.slice(0, 10);
    const days = Math.max(1, duration.days + (duration.ms > 0 ? 1 : 0));
    return { allDay: true, timeZone: null, start: date, end: addDays(date, days) };
  }
  const zone = js.timeZone ?? null;
  if (zone !== null) {
    try {
      validTimeZone(zone);
      const startUtc = lenientUtc(start, zone);
      const endUtc =
        lenientUtc(shiftLocal(start, { days: duration.days, ms: 0 }), zone) + duration.ms;
      return { allDay: false, timeZone: zone, start: startUtc, end: endUtc };
    } catch (error) {
      // Fuseau inconnu venu d'un autre client : affiché comme une heure flottante.
      if (!(error instanceof InvalidTimeZoneError)) throw error;
    }
  }
  return { allDay: false, timeZone: null, start, end: shiftLocal(start, duration) };
}

const local = (value: string | number, zone: string) =>
  typeof value === 'number' ? utcToLocal(new Date(value), zone) : value;

const firstKey = (map: Record<string, unknown> | null | undefined) =>
  map == null ? undefined : Object.keys(map)[0];

export interface EventView {
  id: string;
  calendarId: string;
  uid: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string | null;
  location: string | null;
  description: string | null;
  recurring: boolean;
  /** Répétition simple ; `null` pour un événement seul, ou une règle que NewGate ne sait pas écrire. */
  recurrence: Recurrence | null;
  /** Les dates et la répétition se changent depuis un autre logiciel. */
  fixedDates: boolean;
}

/** Événement dans son propre fuseau. */
export function toEventView(js: JsEvent): EventView {
  const span = spanOf(js);
  const zone = span.timeZone ?? 'UTC';
  const location = firstKey(js.locations);
  return {
    id: js.id,
    calendarId: firstKey(js.calendarIds) ?? '',
    uid: js.uid ?? '',
    title: js.title ?? '',
    start: local(span.start, zone),
    end: local(span.end, zone),
    allDay: span.allDay,
    timeZone: span.timeZone,
    location: location === undefined ? null : (js.locations?.[location]?.name ?? null),
    description: js.description ?? null,
    recurring: isRecurring(js),
    recurrence: recurrenceOf(js),
    fixedDates: hasFixedDates(js),
  };
}

export interface Occurrence {
  /** Événement à ouvrir : la série pour une occurrence. */
  eventId: string;
  occurrenceId: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  timeZone: string | null;
  recurring: boolean;
}

/** Occurrence vue depuis le fuseau de l'utilisateur. */
export function toOccurrence(js: JsEvent, viewerTimeZone: string): Occurrence {
  const span = spanOf(js);
  return {
    eventId: js.baseEventId ?? js.id,
    occurrenceId: js.id,
    calendarId: firstKey(js.calendarIds) ?? '',
    title: js.title ?? '',
    start: local(span.start, viewerTimeZone),
    end: local(span.end, viewerTimeZone),
    allDay: span.allDay,
    timeZone: span.timeZone,
    recurring: isRecurring(js),
  };
}

/** Clé de chemin JMAP (JSON Pointer, RFC 6901). */
const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** Une série se supprime entière ; une seule de ses occurrences, pas encore (D-103). */
export function assertWhole(js: JsEvent): void {
  if (isInstance(js)) throw new ReadOnlyRecurrenceError();
}

/**
 * Correctif JMAP limité aux propriétés modifiées : VALARM, X-*, participants et le reste ne sont
 * jamais réécrits (D-58).
 */
export function eventPatch(js: JsEvent, changes: EventChanges): Record<string, unknown> {
  assertWhole(js);
  const view = toEventView(js);
  const patch: Record<string, unknown> = {};
  if (changes.title !== undefined && changes.title !== view.title) patch.title = changes.title;
  if (changes.description !== undefined) {
    const description = changes.description === '' ? null : changes.description;
    if (description !== view.description) patch.description = description;
  }
  if (changes.location !== undefined) {
    const location = changes.location === '' ? null : changes.location;
    const key = firstKey(js.locations);
    if (location !== view.location) {
      if (key !== undefined) {
        patch[`locations/${pointer(key)}${location === null ? '' : '/name'}`] = location;
      } else if (location !== null) {
        patch.locations = { l1: { '@type': 'Location', name: location } };
      }
    }
  }
  const timingChanged = (['start', 'end', 'allDay', 'timeZone'] as const).some(
    (key) => changes[key] !== undefined,
  );
  const sameRule =
    changes.recurrence === undefined ||
    (changes.recurrence?.frequency === view.recurrence?.frequency &&
      changes.recurrence?.until === view.recurrence?.until);
  if (view.fixedDates && changes.recurrence !== undefined && !(sameRule && view.recurrence)) {
    throw new ReadOnlyRecurrenceError();
  }
  if (!timingChanged && sameRule) return patch;
  const allDay = changes.allDay ?? view.allDay;
  const next = timingToJs({
    start: changes.start ?? view.start,
    end: changes.end ?? view.end,
    allDay,
    timeZone: allDay ? null : (changes.timeZone ?? view.timeZone),
  });
  // Fuseau inconnu, lu comme une heure flottante : il reste celui de l'événement tant qu'on n'en donne pas.
  if (!allDay && next.timeZone === null) next.timeZone = js.timeZone ?? null;
  const current = {
    start: js.start,
    duration: js.duration ?? 'PT0S',
    timeZone: js.timeZone ?? null,
    showWithoutTime: js.showWithoutTime ?? false,
  };
  const dates: Record<string, unknown> = {};
  for (const key of ['start', 'duration', 'timeZone', 'showWithoutTime'] as const) {
    if (next[key] !== current[key]) dates[key] = next[key];
  }
  // La fin d'une série suit la forme de ses dates : récrite quand elles changent.
  const rule = changes.recurrence === undefined ? view.recurrence : changes.recurrence;
  if (!sameRule || (rule !== null && Object.keys(dates).length > 0)) {
    dates.recurrenceRule = rule === null ? null : ruleToJs(rule, next.start, allDay);
  }
  if (Object.keys(dates).length > 0 && view.fixedDates) throw new ReadOnlyRecurrenceError();
  return { ...patch, ...dates };
}
