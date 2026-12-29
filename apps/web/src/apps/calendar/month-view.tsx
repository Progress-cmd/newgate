import { cx, MonthGrid } from '@newgate/ui';
import type { DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Occurrence } from '../../lib/api.ts';
import { BIRTHDAYS } from './birthdays.ts';
import {
  coversDay,
  daysOf,
  formatter,
  fullDate,
  parseDate,
  type Range,
  shiftDays,
  spanOf,
  timeOfDay,
  type Times,
} from './dates.ts';
import { DRAG_TYPE, EventChip } from './event-chip.tsx';
import { type PlainDate, Temporal } from './temporal.ts';

/** Événements affichés par case ; au-delà, un lien vers la vue jour. */
const PER_DAY = 3;

export interface ViewProps {
  range: Range;
  label: string;
  today: PlainDate;
  occurrences: readonly Occurrence[];
  calendarOf: (calendarId: string) => { color: string | null; name: string | undefined };
  onOpen: (occurrence: Occurrence) => void;
  onDay: (day: PlainDate) => void;
  /** Nouvel événement ce jour-là, à ces minutes si on les a choisies. */
  onCreate: (day: PlainDate, slot?: { start: number; end: number }) => void;
  onMove: (occurrence: Occurrence, times: Times) => void;
}

/**
 * Un événement sans durée, écrit ailleurs, ne se déplace pas : l'API demande une fin après le début.
 * Un anniversaire non plus : il est dans la fiche du contact.
 */
export const isMovable = (occurrence: Occurrence) =>
  occurrence.start !== occurrence.end && occurrence.calendarId !== BIRTHDAYS;

export function MonthView({
  range,
  label,
  today,
  occurrences,
  calendarOf,
  onOpen,
  onDay,
  onCreate,
  onMove,
}: ViewProps) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const days = daysOf(range);
  const month = days[Math.floor(days.length / 2)]?.month;
  const dates = fullDate(locale);
  const time = timeOfDay(locale);
  const long = formatter(locale, { weekday: 'long' });
  const short = formatter(locale, { weekday: 'short' });
  const spans = occurrences
    .map((occurrence) => ({ occurrence, span: spanOf(occurrence) }))
    .sort(
      (a, b) =>
        Number(b.occurrence.allDay) - Number(a.occurrence.allDay) ||
        Temporal.PlainDateTime.compare(a.span.start, b.span.start),
    );

  const weeks = [];
  for (let i = 0; i < days.length; i += 7) {
    weeks.push(
      days.slice(i, i + 7).map((day) => {
        const items = spans.filter(({ span }) => coversDay(span, day));
        const shown = items.length > PER_DAY + 1 ? items.slice(0, PER_DAY) : items;
        return {
          key: day.toString(),
          current: day.equals(today),
          outside: day.month !== month,
          onPick: () => {
            onCreate(day);
          },
          onDropItem: (event: DragEvent<HTMLElement>) => {
            const key = event.dataTransfer.getData(DRAG_TYPE);
            const from = event.dataTransfer.getData(`${DRAG_TYPE}-day`);
            const dropped = occurrences.find((o) => o.occurrenceId === key);
            const origin = parseDate(from) ?? dropped?.start.slice(0, 10);
            if (dropped === undefined || origin === undefined || !isMovable(dropped)) return;
            const { days: shift } = Temporal.PlainDate.from(origin).until(day);
            if (shift !== 0) onMove(dropped, shiftDays(dropped, shift));
          },
          header: (
            <button
              type="button"
              aria-label={dates.format(day)}
              className={cx(
                'min-h-6 min-w-6 self-start rounded-full px-1 text-center',
                day.equals(today) ? 'bg-accent text-accent-text' : 'hover:bg-surface',
              )}
              onClick={() => {
                onDay(day);
              }}
            >
              {day.day}
            </button>
          ),
          children:
            items.length === 0 ? undefined : (
              <ul className="flex flex-col gap-0.5">
                {shown.map(({ occurrence, span }) => (
                  <li key={occurrence.occurrenceId}>
                    <EventChip
                      size="line"
                      dragKey={isMovable(occurrence) ? occurrence.occurrenceId : undefined}
                      dragDay={day.toString()}
                      color={calendarOf(occurrence.calendarId).color}
                      calendarName={calendarOf(occurrence.calendarId).name}
                      onOpen={() => {
                        onOpen(occurrence);
                      }}
                    >
                      {!occurrence.allDay && span.start.toPlainDate().equals(day) && (
                        <span className="text-muted max-sm:sr-only">
                          {time.format(span.start)}{' '}
                        </span>
                      )}
                      {occurrence.title}
                    </EventChip>
                  </li>
                ))}
                {shown.length < items.length && (
                  <li>
                    <button
                      type="button"
                      className="min-h-6 px-1 text-xs text-accent underline"
                      onClick={() => {
                        onDay(day);
                      }}
                    >
                      {t('calendar.more', { count: items.length - shown.length })}
                    </button>
                  </li>
                )}
              </ul>
            ),
        };
      }),
    );
  }
  const weekdays = (weeks[0] ?? []).map((_, i) => {
    const day = days[i] ?? today;
    return { long: long.format(day), short: short.format(day) };
  });
  return <MonthGrid caption={label} weekdays={weekdays} weeks={weeks} />;
}
