// Répétition d'un événement : la forme de l'API et la règle JSCalendar (D-103, D-133).
import { z } from 'zod';
import { daysBetween, EndBeforeStartError, LOCAL_DATE, LOCAL_DATE_TIME } from './time.ts';

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;
/** Noms de JSCalendar, du lundi au dimanche. */
export const WEEKDAYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const INTERVAL_MAX = 99;
export const COUNT_MAX = 999;

const fields = {
  frequency: z.enum(FREQUENCIES),
  /** Toutes les `interval` semaines (jours, mois, ans). */
  interval: z.int().min(1).max(INTERVAL_MAX),
  /** Jours d'une répétition par semaine, celui du début compris ; vide : lui seul. */
  weekdays: z.array(z.enum(WEEKDAYS)).max(7),
  /** Premier jour de la semaine : il change les dates d'une semaine sur deux ou plus. */
  firstDay: z.enum(WEEKDAYS),
  /** Nombre de fois, la première comprise. */
  count: z.int().min(1).max(COUNT_MAX).nullable(),
  /** Dernier jour, compris. */
  until: z.string().regex(LOCAL_DATE).nullable(),
};
type Shape = {
  frequency: string;
  weekdays?: unknown[] | undefined;
  count?: number | null | undefined;
  until: string | null;
};
const oneEnd = (r: Shape) => r.count == null || r.until === null;
const daysOfWeeks = (r: Shape) => r.frequency === 'weekly' || (r.weekdays ?? []).length === 0;

/** Une page ouverte avant D-133 n'envoie que `frequency` et `until`. */
export const recurrence = z
  .object({
    ...fields,
    interval: fields.interval.default(1),
    weekdays: fields.weekdays.default([]),
    firstDay: fields.firstDay.default('mo'),
    count: fields.count.default(null),
  })
  .strict()
  .refine(oneEnd)
  .refine(daysOfWeeks);
export type Recurrence = z.output<typeof recurrence>;

/** Modification : ce que la page n'envoie pas garde sa valeur (`merged`). */
export const recurrenceChange = z
  .object(fields)
  .partial({ interval: true, weekdays: true, firstDay: true, count: true })
  .strict()
  .refine(oneEnd)
  .refine(daysOfWeeks);
export type RecurrenceChange = z.output<typeof recurrenceChange>;

export function merged(asked: RecurrenceChange, current: Recurrence | null): Recurrence {
  const { frequency, until } = asked;
  const kept = current?.frequency === frequency ? current : null;
  return {
    frequency,
    until,
    interval: asked.interval ?? kept?.interval ?? 1,
    weekdays: asked.weekdays ?? kept?.weekdays ?? [],
    firstDay: asked.firstDay ?? kept?.firstDay ?? 'mo',
    count: asked.count !== undefined ? asked.count : until === null ? (kept?.count ?? null) : null,
  };
}

// Le 5 janvier 1970 est un lundi.
const dayIndex = (local: string) => ((daysBetween('1970-01-05', local.slice(0, 10)) % 7) + 7) % 7;
const weekdayOf = (local: string) => WEEKDAYS[dayIndex(local)] as Weekday;
const inOrder = (days: readonly Weekday[]) => WEEKDAYS.filter((day) => days.includes(day));

/** Jours dans l'ordre, une fois chacun ; le jour du début en fait partie, sinon la règle est ambiguë (RFC 5545). */
export function canonical(rule: Recurrence, start: string): Recurrence {
  if (rule.frequency !== 'weekly') return rule;
  const first = weekdayOf(start);
  const weekdays = rule.weekdays.length === 0 ? [first] : inOrder(rule.weekdays);
  if (!weekdays.includes(first)) throw new RangeError('jour du début absent de la répétition');
  return { ...rule, weekdays };
}

/** La même règle quand le début change de jour : l'ancien jour laisse sa place au nouveau. */
export function follow(rule: Recurrence, from: string, to: string): Recurrence {
  if (rule.frequency !== 'weekly') return rule;
  const [before, after] = [weekdayOf(from), weekdayOf(to)];
  if (before === after) return rule;
  return { ...rule, weekdays: inOrder([...rule.weekdays.filter((d) => d !== before), after]) };
}

export const sameRule = (a: Recurrence | null, b: Recurrence | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.frequency === b.frequency &&
    a.interval === b.interval &&
    (a.interval === 1 || a.firstDay === b.firstDay) &&
    a.count === b.count &&
    a.until === b.until &&
    a.weekdays.join() === b.weekdays.join());

/** Règle JSCalendar ; `until` est une heure locale de l'événement, le dernier jour compris. */
export function ruleToJs(
  rule: Recurrence,
  start: string,
  allDay: boolean,
): Record<string, unknown> {
  const { frequency, interval, weekdays, firstDay, count, until } = rule;
  if (until !== null && daysBetween(start.slice(0, 10), until) < 0) throw new EndBeforeStartError();
  return {
    '@type': 'RecurrenceRule',
    frequency,
    ...(interval === 1 ? {} : { interval }),
    // Celui de JSCalendar, d'office : lundi.
    ...(interval === 1 || firstDay === 'mo' ? {} : { firstDayOfWeek: firstDay }),
    ...(weekdays.length > 1 ? { byDay: weekdays.map((day) => ({ day })) } : {}),
    ...(count === null ? {} : { count }),
    ...(until === null ? {} : { until: `${until}T${allDay ? '00:00:00' : '23:59:59'}` }),
  };
}

const only = (value: unknown, expected: number) =>
  Array.isArray(value) && value.length === 1 && Number(value[0]) === expected;

/** Jours d'une règle par semaine ; `null` si elle en dit plus (« le premier mardi ») ou oublie celui du début. */
function daysIn(byDay: unknown, start: string): Weekday[] | null {
  if (byDay == null) return [weekdayOf(start)];
  if (!Array.isArray(byDay)) return null;
  const days: Weekday[] = [];
  for (const one of byDay as Record<string, unknown>[]) {
    const day = WEEKDAYS.find((d) => d === one.day);
    if (day === undefined || one.nthOfPeriod != null) return null;
    days.push(day);
  }
  return days.includes(weekdayOf(start)) ? inOrder(days) : null;
}

/** La règle lue ; `null` si NewGate ne saurait pas l'écrire à l'identique. */
export function readRule(
  js: Record<string, unknown>,
  start: string,
  allDay: boolean,
): Recurrence | null {
  const { frequency, until, interval, count, byDay, byMonthDay, byMonth, firstDayOfWeek, ...rest } =
    js;
  const known = FREQUENCIES.find((f) => f === frequency);
  const every = interval ?? 1;
  const times = count ?? null;
  if (known === undefined || typeof every !== 'number' || every > INTERVAL_MAX) return null;
  if (times !== null && (typeof times !== 'number' || times > COUNT_MAX || until != null)) {
    return null;
  }
  if (Object.entries(rest).some(([key, v]) => key !== '@type' && v != null)) return null;
  // Les téléphones redisent le jour et le mois du début : c'est la répétition simple. Un jour sans mois, dans une
  // règle annuelle, veut dire « chaque mois » pour RFC 5545 et « ce mois-là » pour RFC 8984 : on n'y touche pas.
  const dated = known === 'monthly' || (known === 'yearly' && byMonth != null);
  if (byMonthDay != null && !(dated && only(byMonthDay, Number(start.slice(8, 10))))) return null;
  if (byMonth != null && !(known === 'yearly' && only(byMonth, Number(start.slice(5, 7))))) {
    return null;
  }
  let weekdays: Weekday[] = [];
  let firstDay: Weekday = 'mo';
  if (known === 'weekly') {
    const days = daysIn(byDay, start);
    if (days === null) return null;
    weekdays = days;
    firstDay = WEEKDAYS.find((d) => d === firstDayOfWeek) ?? 'mo';
  } else if (byDay != null) return null;
  const rule = { frequency: known, interval: every, weekdays, firstDay, count: times };
  if (until == null) return { ...rule, until: null };
  // Une fin en cours de journée peut exclure l'occurrence de ce jour : elle ne se dit pas en « jusqu'au ».
  if (typeof until !== 'string' || !LOCAL_DATE_TIME.test(until)) return null;
  const last = allDay || until.slice(11) >= start.slice(11);
  return last ? { ...rule, until: until.slice(0, 10) } : null;
}
