// Une répétition et un rappel, en clair.
import { useTranslation } from 'react-i18next';
import { type Recurrence, WEEKDAYS, type Weekday } from '../../lib/api.ts';
import { formatter, fullDate, timeOfDay } from './dates.ts';
import { Temporal } from './temporal.ts';

const DAY = 1440;

/** « lundi », « mardi »… dans la langue de l'interface. */
export function weekdayName(day: Weekday, locale: string): string {
  // Le 1er janvier 2024 est un lundi.
  const date = Temporal.PlainDate.from('2024-01-01').add({ days: WEEKDAYS.indexOf(day) });
  return formatter(locale, { weekday: 'long' }).format(date);
}

/** « Toutes les 2 semaines, lundi et jeudi, 10 fois » ; le seul jour du début se devine. */
export function useRepeatText(): (rule: Recurrence) => string {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return ({ frequency, interval, weekdays, count, until }) =>
    [
      interval === 1
        ? t(`calendar.repeat.${frequency}`)
        : t(`calendar.rule.every.${frequency}`, { n: interval }),
      ...(weekdays.length > 1
        ? [new Intl.ListFormat(locale).format(weekdays.map((day) => weekdayName(day, locale)))]
        : []),
      ...(count === null ? [] : [t('calendar.rule.times', { count })]),
      ...(until === null
        ? []
        : [
            t('calendar.rule.until', {
              date: fullDate(locale).format(Temporal.PlainDate.from(until)),
            }),
          ]),
    ].join(', ');
}

/** Un rappel, `minutes` avant le début ; pour une journée entière, un jour et une heure. */
export function useAlertText(): (minutes: number, allDay: boolean) => string {
  const { t, i18n } = useTranslation();
  return (minutes, allDay) => {
    if (allDay) {
      const days = Math.ceil(minutes / DAY);
      const at = Temporal.PlainDate.from('2024-01-01')
        .toPlainDateTime()
        .add({ minutes: days * DAY - minutes });
      const time = timeOfDay(i18n.language).format(at);
      if (days < 0) return t('calendar.alert.daysAfter', { count: -days, time });
      if (days === 0) return t('calendar.alert.sameDay', { time });
      if (days === 1) return t('calendar.alert.eve', { time });
      return t('calendar.alert.daysBefore', { n: days, time });
    }
    if (minutes === 0) return t('calendar.alert.start');
    if (minutes < 0) return t('calendar.alert.after', { count: -minutes });
    for (const [unit, size] of [
      ['weeks', 7 * DAY],
      ['days', DAY],
      ['hours', 60],
    ] as const) {
      if (minutes % size === 0) return t(`calendar.alert.${unit}`, { count: minutes / size });
    }
    return t('calendar.alert.minutes', { count: minutes });
  };
}
