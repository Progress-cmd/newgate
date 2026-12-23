import type { ReactNode } from 'react';
import { cx } from './class-names.ts';

export interface FileListColumn {
  id: string;
  header: ReactNode;
  className?: string;
}

export interface FileListRow {
  id: string;
  /** Une cellule par colonne ; la première (le nom) est l'en-tête de la ligne. */
  cells: readonly ReactNode[];
}

export interface FileListProps {
  /** Légende (masquée) et nom de la zone défilante. */
  caption: string;
  columns: readonly FileListColumn[];
  rows: readonly FileListRow[];
  busy?: boolean;
  className?: string;
}

/**
 * Tableau de fichiers : la cellule du nom est un en-tête de ligne, pour que le lecteur d'écran
 * l'annonce avec chaque cellule. La zone défilante est focusable (défilement au clavier).
 */
export function FileList({ caption, columns, rows, busy = false, className }: FileListProps) {
  return (
    <div
      role="region"
      aria-label={caption}
      // Zone défilante atteignable au clavier (axe : scrollable-region-focusable).
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      className={cx('overflow-x-auto rounded-md', className)}
    >
      <table aria-busy={busy} className="w-full border-collapse text-start text-md">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border text-sm text-muted">
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={cx('px-3 py-2 text-start font-medium', column.className)}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className="border-b border-border hover:bg-surface">
              {row.cells.map((cell, index) => {
                const cls = cx('px-3 py-2 align-middle', columns[index]?.className);
                return index === 0 ? (
                  <th
                    key={columns[index]?.id ?? index}
                    scope="row"
                    className={cx(cls, 'text-start font-normal [overflow-wrap:anywhere]')}
                  >
                    {cell}
                  </th>
                ) : (
                  <td key={columns[index]?.id ?? index} className={cls}>
                    {cell}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
