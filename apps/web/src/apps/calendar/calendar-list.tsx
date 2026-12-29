import { Icon, VisuallyHidden } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { CalendarInfo } from '../../lib/api.ts';
import { BIRTHDAYS, BIRTHDAYS_COLOR } from './birthdays.ts';

/** Agendas de la barre latérale : les montrer ou les cacher, les nommer, les colorer. */
export function CalendarList({
  calendars,
  hidden,
  onToggle,
  onEdit,
  onCreate,
}: {
  calendars: readonly CalendarInfo[];
  hidden: ReadonlySet<string>;
  onToggle: (calendarId: string) => void;
  onEdit: (calendar: CalendarInfo) => void;
  onCreate: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby="calendar-list" className="flex flex-col gap-1">
      <div className="flex items-center justify-between ps-2">
        <p id="calendar-list" className="text-sm font-medium">
          {t('calendar.calendars.title')}
        </p>
        <button
          type="button"
          className="grid size-9 place-items-center rounded-md text-muted hover:bg-surface pointer-coarse:size-11"
          onClick={onCreate}
        >
          <Icon name="plus" size={18} />
          <VisuallyHidden>{t('calendar.calendars.create')}</VisuallyHidden>
        </button>
      </div>
      <ul>
        {calendars.map((calendar) => (
          <li key={calendar.id} className="flex items-center rounded-md hover:bg-surface">
            <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 pointer-coarse:min-h-11">
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-accent"
                style={calendar.color === null ? undefined : { accentColor: calendar.color }}
                checked={!hidden.has(calendar.id)}
                onChange={() => {
                  onToggle(calendar.id);
                }}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{calendar.name}</span>
            </label>
            <button
              type="button"
              className="grid size-9 shrink-0 place-items-center rounded-md text-muted hover:text-text pointer-coarse:size-11"
              onClick={() => {
                onEdit(calendar);
              }}
            >
              <Icon name="pen" size={16} />
              <VisuallyHidden>
                {t('calendar.calendars.edit', { name: calendar.name })}
              </VisuallyHidden>
            </button>
          </li>
        ))}
        <li className="flex items-center rounded-md hover:bg-surface">
          <label className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 px-2 pointer-coarse:min-h-11">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              style={{ accentColor: BIRTHDAYS_COLOR }}
              checked={!hidden.has(BIRTHDAYS)}
              onChange={() => {
                onToggle(BIRTHDAYS);
              }}
            />
            {t('calendar.birthdays.title')}
          </label>
        </li>
      </ul>
    </section>
  );
}
