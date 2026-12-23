import { cx, TimeGrid } from '@newgate/ui';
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
  timesOf,
} from './dates.ts';
import { EventChip } from './event-chip.tsx';
import { isMovable, type ViewProps } from './month-view.tsx';
import { Temporal } from './temporal.ts';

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
  onCreate,
  onMove,
  nowMinute,
}: ViewProps & { nowMinute: number }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dates = fullDate(locale);
  const time = timeOfDay(locale);
  const weekday = formatter(locale, { weekday: 'short', day: 'numeric' });
  const letter = formatter(locale, { weekday: 'narrow' });
  const several = daysOf(range).length > 1;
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
          {several && (
            <span className="flex flex-col sm:hidden">
              <span>{letter.format(day)}</span>
              <span>{day.day}</span>
            </span>
          )}
          <span className={several ? 'max-sm:hidden' : undefined}>{weekday.format(day)}</span>
        </button>
      ),
      allDay:
        allDay.length === 0
          ? undefined
          : allDay.map(({ occurrence }) => (
              <EventChip
                key={occurrence.occurrenceId}
                size="line"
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
          // Un événement qui passe minuit n'a qu'un morceau ici : il se change par le formulaire.
          movable:
            isMovable(occurrence) &&
            span.start.toPlainDate().equals(day) &&
            Temporal.PlainDateTime.compare(span.end, day.add({ days: 1 }).toPlainDateTime()) <= 0,
          children: (
            <EventChip
              color={calendarOf(occurrence.calendarId).color}
              calendarName={calendarOf(occurrence.calendarId).name}
              onOpen={() => {
                onOpen(occurrence);
              }}
            >
              {/* Sept colonnes sur téléphone : le titre passe à la ligne, l'heure se lit dans la grille. */}
              <span
                className={cx(
                  'block font-medium',
                  several ? 'sm:truncate max-sm:[overflow-wrap:anywhere]' : 'truncate',
                )}
              >
                {occurrence.title}
              </span>
              <span className={cx('block truncate text-muted', several && 'max-sm:sr-only')}>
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
      nowMinute={nowMinute}
      gestures={{
        onCreate: (day, start, end) => {
          onCreate(Temporal.PlainDate.from(day), { start, end });
        },
        onChange: (key, day, start, end) => {
          const moved = occurrences.find((o) => o.occurrenceId === key);
          if (moved === undefined) return;
          const times = timesOf(day, start, end);
          if (times.start !== moved.start || times.end !== moved.end) onMove(moved, times);
        },
        rangeLabel: (start, end) => {
          const midnight = Temporal.PlainDate.from('2000-01-03').toPlainDateTime();
          const at = (minutes: number) => time.format(midnight.add({ minutes }));
          return `${at(start)} – ${at(end)}`;
        },
      }}
    />
  );
}
