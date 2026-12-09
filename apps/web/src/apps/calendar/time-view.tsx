import { TimeGrid } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import {
  coversDay,
  daysOf,
  formatter,
  fullDate,
  hourLabels,
  minutesIn,
  spanOf,
  timeOfDay,
} from './dates.ts';
import { EventChip } from './event-chip.tsx';
import type { ViewProps } from './month-view.tsx';

/** Début de journée montré à l'ouverture des vues semaine et jour. */
const SCROLL_TO_MINUTE = 7 * 60;

export function TimeView({
  range,
  label,
  today,
  occurrences,
  calendarOf,
  onOpen,
  onDay,
}: ViewProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dates = fullDate(locale);
  const time = timeOfDay(locale);
  const weekday = formatter(locale, { weekday: 'short', day: 'numeric' });
  const spans = occurrences.map((occurrence) => ({ occurrence, span: spanOf(occurrence) }));
  const columns = daysOf(range).map((day) => {
    const covering = spans.filter(({ span }) => coversDay(span, day));
    const allDay = covering.filter(({ occurrence }) => occurrence.allDay);
    return {
      key: day.toString(),
      current: day.equals(today),
      header: (
        <button
          type="button"
          aria-label={dates.format(day)}
          className="min-h-6 w-full truncate rounded-sm px-1 hover:bg-surface"
          onClick={() => {
            onDay(day);
          }}
        >
          {weekday.format(day)}
        </button>
      ),
      allDay:
        allDay.length === 0
          ? undefined
          : allDay.map(({ occurrence }) => (
              <EventChip
                key={occurrence.occurrenceId}
                compact
                color={calendarOf(occurrence.calendarId).color}
                calendarName={calendarOf(occurrence.calendarId).name}
                onOpen={() => {
                  onOpen(occurrence);
                }}
              >
                {occurrence.title}
              </EventChip>
            )),
      items: covering
        .filter(({ occurrence }) => !occurrence.allDay)
        .map(({ occurrence, span }) => ({
          key: occurrence.occurrenceId,
          ...minutesIn(span, day),
          children: (
            <EventChip
              color={calendarOf(occurrence.calendarId).color}
              calendarName={calendarOf(occurrence.calendarId).name}
              onOpen={() => {
                onOpen(occurrence);
              }}
            >
              <span className="block truncate font-medium">{occurrence.title}</span>
              <span className="block truncate text-muted">
                {time.format(span.start)} – {time.format(span.end)}
              </span>
            </EventChip>
          ),
        })),
    };
  });
  return (
    <TimeGrid
      label={label}
      allDayLabel={t('calendar.allDay')}
      hoursLabel={t('calendar.hours')}
      hours={hourLabels(locale)}
      columns={columns}
      scrollToMinute={SCROLL_TO_MINUTE}
    />
  );
}
