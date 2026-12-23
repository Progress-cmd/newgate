import { cx } from './class-names.ts';

/** Tracés sur une grille de 24, au trait. */
const PATHS = {
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  close: 'M6 6l12 12 M18 6 6 18',
  files: 'M3 6h6l2 2h10v11H3z',
  mail: 'M3 6h18v12H3z M3 7l9 7 9-7',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  people: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-4 4-6 8-6s8 2 8 6',
  plus: 'M12 5v14 M5 12h14',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M16.5 16.5 21 21',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
} as const;

export type IconName = keyof typeof PATHS;

/** Icône décorative : le libellé, visible ou masqué, est toujours dit en texte à côté. */
export function Icon({
  name,
  size = 20,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx('shrink-0', className)}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
