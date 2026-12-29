// Calculs de dates de l'agenda (Temporal) et formats de la langue de l'interface (Intl).
import { ApiError, type Occurrence } from '../../lib/api.ts';
import type { CalendarViewName } from './search.ts';
import { type PlainDate, type PlainDateTime, Temporal } from './temporal.ts';

/** Jours montrés par la vue liste. */
const LIST_DAYS = 30;

export interface Range {
  from: PlainDate;
  /** Exclu. */
  to: PlainDate;
}

export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function today(timeZone: string): PlainDate {
  return Temporal.Now.plainDateISO(timeZone);
}

export function parseDate(value: string | undefined): PlainDate | undefined {
  if (value === undefined) return undefined;
  try {
    return Temporal.PlainDate.from(value, { overflow: 'reject' });
  } catch {
    return undefined;
  }
}

/** Premier jour de la semaine (1 = lundi … 7 = dimanche) selon la langue : lundi en français. */
export function firstDayOfWeek(locale: string): number {
  const intl = new Intl.Locale(locale) as Intl.Locale & {
    getWeekInfo?: () => { firstDay: number };
    weekInfo?: { firstDay: number };
  };
  const info = intl.getWeekInfo?.() ?? intl.weekInfo;
  if (info !== undefined) return info.firstDay;
  return /^en(?:-US)?$/i.test(locale) ? 7 : 1;
}

export function startOfWeek(date: PlainDate, firstDay: number): PlainDate {
  return date.subtract({ days: (date.dayOfWeek - firstDay + 7) % 7 });
}

/** Jours affichés : semaines entières pour un mois. */
export function rangeOf(view: CalendarViewName, date: PlainDate, firstDay: number): Range {
  if (view === 'day') return { from: date, to: date.add({ days: 1 }) };
  if (view === 'list') return { from: date, to: date.add({ days: LIST_DAYS }) };
  if (view === 'week') {
    const from = startOfWeek(date, firstDay);
    return { from, to: from.add({ days: 7 }) };
  }
  const first = date.with({ day: 1 });
  const last = date.with({ day: date.daysInMonth });
  return { from: startOfWeek(first, firstDay), to: startOfWeek(last, firstDay).add({ days: 7 }) };
}

export function shift(view: CalendarViewName, date: PlainDate, step: number): PlainDate {
  if (view === 'month') return date.add({ months: step });
  if (view === 'week') return date.add({ weeks: step });
  return date.add({ days: step * (view === 'list' ? LIST_DAYS : 1) });
}

export function daysOf(range: Range): PlainDate[] {
  const days: PlainDate[] = [];
  for (let d = range.from; Temporal.PlainDate.compare(d, range.to) < 0; d = d.add({ days: 1 })) {
    days.push(d);
  }
  return days;
}

export interface Span {
  start: PlainDateTime;
  /** Exclue. */
  end: PlainDateTime;
}

/** Occurrence en heures locales de l'affichage ; une journée entière va de minuit à minuit. */
export function spanOf(occurrence: Pick<Occurrence, 'start' | 'end'>): Span {
  const at = (value: string) =>
    value.length === 10
      ? Temporal.PlainDate.from(value).toPlainDateTime()
      : Temporal.PlainDateTime.from(value);
  return { start: at(occurrence.start), end: at(occurrence.end) };
}

/** Minutes depuis minuit, maintenant. */
export function minuteOfDay(timeZone: string): number {
  const now = Temporal.Now.plainTimeISO(timeZone);
  return now.hour * 60 + now.minute;
}

/** Même forme que l'API : une date, ou une heure locale. */
export type Times = Pick<Occurrence, 'start' | 'end'>;

/** Ce créneau d'un jour, en heures locales de l'affichage. */
export function timesOf(day: string, startMinute: number, endMinute: number): Times {
  const midnight = Temporal.PlainDate.from(day).toPlainDateTime();
  const at = (minutes: number) => midnight.add({ minutes }).toString({ smallestUnit: 'second' });
  return { start: at(startMinute), end: at(endMinute) };
}

/** L'occurrence, le même temps plus loin. */
export function shiftDays(occurrence: Occurrence, days: number): Times {
  const { start, end } = spanOf(occurrence);
  const text = (t: PlainDateTime) =>
    occurrence.allDay ? t.toPlainDate().toString() : t.toString({ smallestUnit: 'second' });
  return { start: text(start.add({ days })), end: text(end.add({ days })) };
}

/** Ce qui s'écrit pour ne changer que cette occurrence : l'événement, ou une seule date de sa série. */
export const idOf = (occurrence: Occurrence): string =>
  occurrence.recurring ? occurrence.occurrenceId : occurrence.eventId;

/**
 * Heures de l'affichage dites dans le fuseau de l'événement, qui le garde. Une heure que le passage à l'heure d'été
 * saute est refusée, comme dans le formulaire : la décaler changerait la durée sans le dire.
 */
export function inEventZone(occurrence: Occurrence, times: Times, viewer: string): Times {
  const zone = occurrence.timeZone;
  if (occurrence.allDay || zone === null) return times;
  const convert = (value: string) => {
    const local = Temporal.PlainDateTime.from(value);
    const zoned = local.toZonedDateTime(viewer);
    if (!zoned.toPlainDateTime().equals(local)) {
      throw new ApiError(422, '/problems/nonexistent-local-time');
    }
    return zoned.withTimeZone(zone).toPlainDateTime().toString({ smallestUnit: 'second' });
  };
  return { start: convert(times.start), end: convert(times.end) };
}

/** L'occurrence touche ce jour ; un événement sans durée compte le jour de son début. */
export function coversDay(span: Span, day: PlainDate): boolean {
  const dayStart = day.toPlainDateTime();
  const dayEnd = day.add({ days: 1 }).toPlainDateTime();
  if (Temporal.PlainDateTime.compare(span.start, span.end) === 0) {
    return span.start.toPlainDate().equals(day);
  }
  return (
    Temporal.PlainDateTime.compare(span.start, dayEnd) < 0 &&
    Temporal.PlainDateTime.compare(span.end, dayStart) > 0
  );
}

/** Partie de l'occurrence dans ce jour, en minutes depuis minuit (0 à 1440). */
export function minutesIn(span: Span, day: PlainDate): { startMinute: number; endMinute: number } {
  const dayStart = day.toPlainDateTime();
  const minutes = (t: PlainDateTime) =>
    Math.max(0, Math.min(1440, dayStart.until(t, { largestUnit: 'minutes' }).minutes));
  return { startMinute: minutes(span.start), endMinute: minutes(span.end) };
}

const utc = (d: PlainDate | PlainDateTime) =>
  Date.UTC(d.year, d.month - 1, d.day, 'hour' in d ? d.hour : 0, 'minute' in d ? d.minute : 0);

/** Formateur Intl pour des dates sans fuseau (le calcul est fait en UTC, sans décalage). */
export function formatter(locale: string, options: Intl.DateTimeFormatOptions) {
  const format = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
  return {
    format: (d: PlainDate | PlainDateTime) => format.format(utc(d)),
    range: (a: PlainDate | PlainDateTime, b: PlainDate | PlainDateTime) =>
      format.formatRange(utc(a), utc(b)),
  };
}

export const fullDate = (locale: string) =>
  formatter(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

export const timeOfDay = (locale: string) =>
  formatter(locale, { hour: 'numeric', minute: '2-digit' });

/** Les 24 heures au format de la langue (13:00 en français, 1:00 PM en anglais). */
export function hourLabels(locale: string): string[] {
  const time = timeOfDay(locale);
  const midnight = Temporal.PlainDate.from('2000-01-03').toPlainDateTime();
  return Array.from({ length: 24 }, (_, hour) => time.format(midnight.with({ hour })));
}

export function periodLabel(
  view: CalendarViewName,
  date: PlainDate,
  range: Range,
  locale: string,
): string {
  if (view === 'month') return formatter(locale, { month: 'long', year: 'numeric' }).format(date);
  if (view === 'day') return fullDate(locale).format(date);
  return formatter(locale, { day: 'numeric', month: 'short', year: 'numeric' }).range(
    range.from,
    range.to.subtract({ days: 1 }),
  );
}

/** Quand a lieu l'occurrence, en clair (jours inclus pour une journée entière). */
export function whenLabel(
  occurrence: Pick<Occurrence, 'start' | 'end' | 'allDay'>,
  locale: string,
): string {
  const span = spanOf(occurrence);
  if (occurrence.allDay) {
    const first = span.start.toPlainDate();
    const last = span.end.toPlainDate().subtract({ days: 1 });
    const dates = fullDate(locale);
    return Temporal.PlainDate.compare(last, first) <= 0
      ? dates.format(first)
      : dates.range(first, last);
  }
  return formatter(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).range(span.start, span.end);
}
