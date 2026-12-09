import { type ReactNode, useEffect, useId, useRef } from 'react';
import { cx } from './class-names.ts';

const DAY_MINUTES = 24 * 60;
/** Hauteur minimale d'un élément, en minutes : 30 min font 24 px, une cible tactile (WCAG 2.5.8). */
const MIN_MINUTES = 30;

export interface TimeGridItem {
  key: string;
  /** Minutes depuis minuit, de 0 à 1440, dans le fuseau de l'affichage. */
  startMinute: number;
  endMinute: number;
  children: ReactNode;
}

export interface TimeGridColumn {
  key: string;
  header: ReactNode;
  current?: boolean;
  /** Contenu de la ligne « journée entière » de ce jour. */
  allDay?: ReactNode;
  items: readonly TimeGridItem[];
}

export interface TimeGridProps {
  /** Nom de la région (la période affichée). */
  label: string;
  allDayLabel: string;
  /** Nom de la zone des heures, qui défile. */
  hoursLabel: string;
  /** Les 24 heures, au format de la langue. */
  hours: readonly string[];
  columns: readonly TimeGridColumn[];
  /** Défilement initial (le début de journée plutôt que minuit). */
  scrollToMinute?: number;
}

export interface Lane {
  lane: number;
  /** Nombre de colonnes du groupe d'éléments qui se chevauchent. */
  lanes: number;
}

/** Côte à côte les éléments qui se chevauchent ; résultat dans l'ordre de l'entrée. */
export function layoutLanes(items: readonly { startMinute: number; endMinute: number }[]): Lane[] {
  const result: Lane[] = items.map(() => ({ lane: 0, lanes: 1 }));
  const order = items
    .map((item, index) => ({
      index,
      start: item.startMinute,
      end: Math.max(item.endMinute, item.startMinute + MIN_MINUTES),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let group: number[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -Infinity;
  const close = () => {
    for (const index of group) (result[index] as Lane).lanes = laneEnds.length;
    group = [];
    laneEnds = [];
  };
  for (const item of order) {
    if (item.start >= groupEnd) close();
    let lane = laneEnds.findIndex((end) => end <= item.start);
    if (lane === -1) lane = laneEnds.push(item.end) - 1;
    else laneEnds[lane] = item.end;
    (result[item.index] as Lane).lane = lane;
    group.push(item.index);
    groupEnd = group.length === 1 ? item.end : Math.max(groupEnd, item.end);
  }
  close();
  return result;
}

const percent = (minutes: number) => `${String((minutes / DAY_MINUTES) * 100)}%`;
const COLUMNS = 'grid grid-cols-[3.5rem_repeat(var(--days),minmax(0,1fr))]';

/** Vues semaine et jour : une colonne par jour, les heures de 0 à 24 h, défilement vertical. */
export function TimeGrid({
  label,
  allDayLabel,
  hoursLabel,
  hours,
  columns,
  scrollToMinute,
}: TimeGridProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const headerId = (key: string) => `${baseId}-${key}`;
  useEffect(() => {
    const element = scroller.current;
    if (scrollToMinute === undefined || element === null) return;
    if (typeof element.scrollTo !== 'function') return;
    element.scrollTo({ top: (scrollToMinute / DAY_MINUTES) * element.scrollHeight });
  }, [scrollToMinute]);
  const days = { '--days': String(columns.length) } as Record<string, string>;

  return (
    <section aria-label={label} className="flex flex-col rounded-md border border-border">
      <div className={cx(COLUMNS, 'border-b border-border')} style={days}>
        <div />
        {columns.map((column) => (
          <div
            key={column.key}
            id={headerId(column.key)}
            aria-current={column.current === true ? 'date' : undefined}
            className={cx(
              'min-w-0 px-1 py-2 text-center text-sm',
              column.current === true && 'font-semibold text-accent',
            )}
          >
            {column.header}
          </div>
        ))}
      </div>
      <div className={cx(COLUMNS, 'border-b border-border')} style={days}>
        <div className="px-1 py-1 text-xs text-muted">{allDayLabel}</div>
        {columns.map((column) => (
          <div key={column.key} className="flex min-w-0 flex-col gap-1 border-s border-border p-1">
            {column.allDay}
          </div>
        ))}
      </div>
      <div
        ref={scroller}
        role="region"
        aria-label={hoursLabel}
        // Zone défilante atteignable au clavier, même vide (axe : scrollable-region-focusable).
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        className="max-h-[65vh] overflow-y-auto"
      >
        <div className={cx(COLUMNS, 'relative h-[72rem]')} style={days}>
          <div className="flex flex-col">
            {hours.map((hour) => (
              <div key={hour} className="h-12 shrink-0 px-1 text-end text-xs text-muted">
                {hour}
              </div>
            ))}
          </div>
          {columns.map((column) => {
            const lanes = layoutLanes(column.items);
            return (
              <div
                key={column.key}
                role="group"
                aria-labelledby={headerId(column.key)}
                className="relative min-w-0 border-s border-border"
              >
                {hours.map((hour) => (
                  <div key={hour} aria-hidden="true" className="h-12 border-t border-border" />
                ))}
                {column.items.map((item, index) => {
                  const lane = lanes[index] ?? { lane: 0, lanes: 1 };
                  const start = Math.max(0, Math.min(item.startMinute, DAY_MINUTES - MIN_MINUTES));
                  const end = Math.min(DAY_MINUTES, Math.max(item.endMinute, start + MIN_MINUTES));
                  return (
                    <div
                      key={item.key}
                      // Pas d'overflow-hidden : le contour de focus du bouton déborde.
                      className="absolute p-px"
                      style={{
                        top: percent(start),
                        height: percent(end - start),
                        left: `${String((lane.lane / lane.lanes) * 100)}%`,
                        width: `${String(100 / lane.lanes)}%`,
                      }}
                    >
                      {item.children}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
