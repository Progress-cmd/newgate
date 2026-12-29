import { Alert, Spinner } from '@newgate/ui';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { FoundEvent } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { fullDate, spanOf, whenLabel } from './dates.ts';
import { EventChip } from './event-chip.tsx';
import { useRepeatText } from './labels.ts';
import type { ViewProps } from './month-view.tsx';
import { useEventSearch } from './queries.ts';

/** Événements trouvés, ceux qui viennent d'abord ; une série y est une fois. */
export function SearchResults({
  query,
  timeZone,
  calendarOf,
  onOpen,
}: Pick<ViewProps, 'calendarOf' | 'onOpen'> & { query: string; timeZone: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const repeatText = useRepeatText();
  const id = useId();
  const { data, isPending, isError, error } = useEventSearch(query, timeZone);

  const when = (found: FoundEvent) => {
    if (!found.recurring) return whenLabel(found, locale);
    const date = fullDate(locale).format(spanOf(found).start);
    const since = t('calendar.search.since', { date });
    return found.recurrence === null ? since : `${since} · ${repeatText(found.recurrence)}`;
  };
  const groups = (['coming', 'past'] as const).map((name) => ({
    name,
    items: data?.items.filter((one) => one.past === (name === 'past')) ?? [],
  }));

  return (
    <>
      <h2 className="sr-only">{t('calendar.search.results')}</h2>
      {isError && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {isPending && <Spinner label={t('app.loading')} />}
      {/* Résultat annoncé sans déplacer le focus (WCAG 4.1.3). */}
      <p role="status" className="text-muted">
        {data !== undefined &&
          (data.items.length === 0
            ? t('calendar.search.none')
            : t('calendar.search.found', { count: data.items.length }))}
      </p>
      {data?.truncated === true && <Alert tone="info">{t('calendar.search.truncated')}</Alert>}
      {groups.map(
        ({ name, items }) =>
          items.length > 0 && (
            <section
              key={name}
              aria-labelledby={`${id}-${name}`}
              className="flex flex-col gap-2 not-first:mt-2"
            >
              <h3 id={`${id}-${name}`} className="font-medium">
                {t(`calendar.search.${name}`)}
              </h3>
              <ul className="flex flex-col gap-2">
                {items.map((found) => {
                  const { color, name: calendarName } = calendarOf(found.calendarId);
                  return (
                    <li key={found.occurrenceId}>
                      <EventChip
                        size="large"
                        color={color}
                        calendarName={calendarName}
                        onOpen={() => {
                          onOpen(found);
                        }}
                      >
                        <span className="block text-md font-medium break-words">{found.title}</span>
                        <span className="block text-sm text-muted">{when(found)}</span>
                        {found.location !== null && (
                          <span className="block text-sm break-words text-muted">
                            {found.location}
                          </span>
                        )}
                      </EventChip>
                    </li>
                  );
                })}
              </ul>
            </section>
          ),
      )}
    </>
  );
}
