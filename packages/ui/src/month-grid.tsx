import type { ReactNode } from 'react';
import { cx } from './class-names.ts';
import { VisuallyHidden } from './visually-hidden.tsx';

export interface MonthGridDay {
  key: string;
  /** En-tête de la case : numéro du jour, souvent un bouton vers la vue jour. */
  header: ReactNode;
  /** Aujourd'hui (`aria-current="date"`) ; l'en-tête le marque à l'écran, pas la case. */
  current?: boolean;
  /** Jour d'un autre mois, affiché en retrait. */
  outside?: boolean;
  children?: ReactNode;
}

export interface MonthGridProps {
  /** Nom du tableau (le mois affiché). */
  caption: string;
  /** Jours de la semaine dans l'ordre des colonnes : abrégés à l'écran, entiers pour la synthèse vocale. */
  weekdays: readonly { long: string; short: string }[];
  weeks: readonly (readonly MonthGridDay[])[];
}

/** Vue mois : un tableau de semaines, une colonne par jour, largeur fixe (rien ne déborde à 320 px). */
export function MonthGrid({ caption, weekdays, weeks }: MonthGridProps) {
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          {weekdays.map((day) => (
            <th key={day.long} scope="col" className="px-1 py-2 text-center font-medium text-muted">
              <span aria-hidden="true">{day.short}</span>
              <VisuallyHidden>{day.long}</VisuallyHidden>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week) => (
          <tr key={week[0]?.key}>
            {week.map((day) => (
              <td
                key={day.key}
                aria-current={day.current === true ? 'date' : undefined}
                className={cx(
                  'h-24 border border-border p-1 align-top',
                  day.outside === true && 'bg-surface text-muted',
                )}
              >
                <div className="flex flex-col gap-1">
                  {day.header}
                  {day.children}
                </div>
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
