// Une répétition, telle que le formulaire la tient, et sa lecture.
import type { CalendarEvent, Recurrence, Weekday } from '../../lib/api.ts';
import { WEEKDAYS } from '../../lib/api.ts';
import { parseDate } from './dates.ts';

export const ENDS = ['never', 'until', 'count'] as const;

export interface RepeatChoice {
  frequency: Recurrence['frequency'] | 'never';
  interval: string;
  /** Jours choisis en plus de celui du début. */
  others: readonly Weekday[];
  firstDay: Weekday;
  ends: (typeof ENDS)[number];
  until: string;
  count: string;
}
export type RepeatProblem =
  'intervalInvalid' | 'untilInvalid' | 'untilBeforeStart' | 'countInvalid';

export function weekdayOf(date: string): Weekday | undefined {
  const day = parseDate(date)?.dayOfWeek;
  return day === undefined ? undefined : WEEKDAYS[day - 1];
}

/** `firstDay` : celui de la langue, tant que la règle n'en dépend pas encore. */
export function choiceOf(
  recurrence: CalendarEvent['recurrence'],
  start: string,
  firstDay: Weekday,
): RepeatChoice {
  const { count = null, until = null } = recurrence ?? {};
  return {
    frequency: recurrence?.frequency ?? 'never',
    interval: String(recurrence?.interval ?? 1),
    others: (recurrence?.weekdays ?? []).filter((day) => day !== weekdayOf(start)),
    firstDay: recurrence !== null && recurrence.interval > 1 ? recurrence.firstDay : firstDay,
    ends: count !== null ? 'count' : until !== null ? 'until' : 'never',
    until: until ?? '',
    count: String(count ?? 10),
  };
}

const numberIn = (value: string, max: number) => {
  const n = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  return n >= 1 && n <= max ? n : null;
};

/** La répétition choisie, ou le champ qui ne va pas. */
export function readRepeat(
  choice: RepeatChoice,
  start: string,
): { recurrence: Recurrence | null } | { problem: RepeatProblem } {
  const { frequency, ends } = choice;
  if (frequency === 'never') return { recurrence: null };
  const interval = numberIn(choice.interval, 99);
  if (interval === null) return { problem: 'intervalInvalid' };
  const count = ends === 'count' ? numberIn(choice.count, 999) : null;
  if (ends === 'count' && count === null) return { problem: 'countInvalid' };
  const until = ends === 'until' ? choice.until : null;
  if (until === '') return { problem: 'untilInvalid' };
  // Les dates s'écrivent AAAA-MM-JJ : leur ordre est celui du texte.
  if (until !== null && until < start) return { problem: 'untilBeforeStart' };
  const first = weekdayOf(start);
  const weekdays =
    frequency === 'weekly'
      ? WEEKDAYS.filter((day) => day === first || choice.others.includes(day))
      : [];
  const firstDay = frequency === 'weekly' ? choice.firstDay : 'mo';
  return { recurrence: { frequency, interval, weekdays, firstDay, count, until } };
}
