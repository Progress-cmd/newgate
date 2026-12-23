import { useTranslation } from 'react-i18next';
import { coversDay, daysOf, fullDate, spanOf, whenLabel } from './dates.ts';
import { EventChip } from './event-chip.tsx';
import type { ViewProps } from './month-view.tsx';

/** Événements à venir, jour par jour ; un événement de plusieurs jours est dit une fois, au premier jour montré. */
export function ListView({
  range,
  occurrences,
  calendarOf,
  onOpen,
}: Pick<ViewProps, 'range' | 'occurrences' | 'calendarOf' | 'onOpen'>) {
  const { i18n } = useTranslation();
  const locale = i18n.language;
  const dates = fullDate(locale);
  const said = new Set<string>();
  const days = daysOf(range).flatMap((day) => {
    const items = occurrences.filter((o) => !said.has(o.occurrenceId) && coversDay(spanOf(o), day));
    for (const { occurrenceId } of items) said.add(occurrenceId);
    return items.length === 0 ? [] : [{ day, items }];
  });
  return (
    <div className="flex flex-col gap-6">
      {days.map(({ day, items }) => (
        <section key={day.toString()} className="flex flex-col gap-2">
          <h3 className="font-medium first-letter:uppercase">{dates.format(day)}</h3>
          <ul className="flex flex-col gap-2">
            {items.map((occurrence) => {
              const { color, name } = calendarOf(occurrence.calendarId);
              return (
                <li key={occurrence.occurrenceId}>
                  <EventChip
                    size="large"
                    color={color}
                    calendarName={name}
                    onOpen={() => {
                      onOpen(occurrence);
                    }}
                  >
                    <span className="block text-md font-medium break-words">
                      {occurrence.title}
                    </span>
                    <span className="block text-sm text-muted">
                      {whenLabel(occurrence, locale)}
                    </span>
                  </EventChip>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
