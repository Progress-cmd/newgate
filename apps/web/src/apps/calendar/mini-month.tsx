import { cx, Icon, VisuallyHidden } from '@newgate/ui';
import { type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { daysOf, firstDayOfWeek, formatter, fullDate, rangeOf } from './dates.ts';
import type { PlainDate } from './temporal.ts';

const ARROWS: Partial<Record<string, number>> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -7,
  ArrowDown: 7,
};

/**
 * Petit mois de la barre latérale : va à un jour sans changer de vue. Un seul arrêt de tabulation, puis les flèches
 * de jour en jour et de semaine en semaine.
 */
export function MiniMonth({
  date,
  today,
  onPick,
}: {
  date: PlainDate;
  today: PlainDate;
  onPick: (day: PlainDate) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [shown, setShown] = useState({ month: date.with({ day: 1 }), of: date.toString() });
  // La page est allée ailleurs : le petit mois la suit.
  if (shown.of !== date.toString()) {
    setShown({ month: date.with({ day: 1 }), of: date.toString() });
  }
  const { month } = shown;
  const table = useRef<HTMLTableElement>(null);
  /** Jour atteint aux flèches, à qui donner le focus une fois son mois affiché. */
  const [reached, setReached] = useState<PlainDate | null>(null);
  useEffect(() => {
    if (reached !== null) table.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [reached]);
  const days = daysOf(rangeOf('month', month, firstDayOfWeek(locale)));
  const within = (day: PlainDate | null) => day !== null && days.some((d) => d.equals(day));
  const stop = reached !== null && within(reached) ? reached : within(date) ? date : month;
  const onKeyDown = (event: KeyboardEvent, day: PlainDate) => {
    const step = ARROWS[event.key];
    if (step === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const next = day.add({ days: step });
    if (!within(next)) setShown((s) => ({ ...s, month: next.with({ day: 1 }) }));
    setReached(next);
  };
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
  const dates = fullDate(locale);
  const narrow = formatter(locale, { weekday: 'narrow' });
  const long = formatter(locale, { weekday: 'long' });
  const label = formatter(locale, { month: 'long', year: 'numeric' }).format(month);
  const step = (months: number, name: string, flip: boolean) => (
    <button
      type="button"
      className="grid size-9 place-items-center rounded-md text-muted hover:bg-surface pointer-coarse:size-11"
      onClick={() => {
        setShown((s) => ({ ...s, month: s.month.add({ months }) }));
      }}
    >
      <Icon
        name="chevron"
        size={16}
        className={flip ? 'rotate-180 rtl:rotate-0' : 'rtl:rotate-180'}
      />
      <VisuallyHidden>{name}</VisuallyHidden>
    </button>
  );
  return (
    <div role="group" aria-label={t('calendar.mini.label')} className="flex flex-col">
      <div className="flex items-center justify-between ps-2">
        <p aria-live="polite" className="text-sm font-medium first-letter:uppercase">
          {label}
        </p>
        <div className="flex">
          {step(-1, t('calendar.mini.previous'), true)}
          {step(1, t('calendar.mini.next'), false)}
        </div>
      </div>
      <table ref={table} className="w-full table-fixed text-center text-xs">
        <caption className="sr-only">{label}</caption>
        <thead>
          <tr>
            {(weeks[0] ?? []).map((day) => (
              <th key={day.dayOfWeek} scope="col" className="py-1 font-normal text-muted">
                <span aria-hidden="true">{narrow.format(day)}</span>
                <VisuallyHidden>{long.format(day)}</VisuallyHidden>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]?.toString()}>
              {week.map((day) => (
                <td key={day.toString()}>
                  <button
                    type="button"
                    data-closes-drawer=""
                    tabIndex={day.equals(stop) ? 0 : -1}
                    onKeyDown={(event) => {
                      onKeyDown(event, day);
                    }}
                    aria-label={dates.format(day)}
                    aria-current={day.equals(today) ? 'date' : undefined}
                    aria-pressed={day.equals(date)}
                    className={cx(
                      'mx-auto grid size-7 place-items-center rounded-full pointer-coarse:size-9',
                      day.equals(today)
                        ? 'bg-accent text-accent-text'
                        : day.equals(date)
                          ? 'bg-tint font-semibold text-accent'
                          : 'hover:bg-surface',
                      day.month !== month.month && !day.equals(today) && 'text-muted',
                    )}
                    onClick={() => {
                      onPick(day);
                    }}
                  >
                    {day.day}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
