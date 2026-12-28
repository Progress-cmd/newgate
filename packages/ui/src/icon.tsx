import { cx } from './class-names.ts';

/** Tracés sur une grille de 24, au trait. */
const PATHS = {
  archive: 'M3 5h18v4H3z M5 9v11h14V9 M10 13h4',
  back: 'M4 12h12a4 4 0 0 1 0 8h-4 M8 8l-4 4 4 4',
  bold: 'M7 5h6a3.5 3.5 0 0 1 0 7H7z M7 12h7a3.5 3.5 0 0 1 0 7H7z',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  chevron: 'M9 5l7 7-7 7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 7v5l3 2',
  close: 'M6 6l12 12 M18 6 6 18',
  copy: 'M9 9h11v11H9z M5 15H4V4h11v1',
  document: 'M6 3h8l4 4v14H6z M9 12h6 M9 16h6',
  download: 'M12 4v12 M7 11l5 5 5-5 M5 20h14',
  file: 'M6 3h8l4 4v14H6z M14 3v4h4',
  files: 'M3 6h6l2 2h10v11H3z',
  filter: 'M4 6h16 M7 12h10 M10 18h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  forward: 'M14 6l6 6-6 6 M20 12H9a5 5 0 0 0-5 5v2',
  grid: 'M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z',
  heading: 'M6 5v14 M18 5v14 M6 12h12',
  image: 'M4 5h16v14H4z M4 16l5-5 5 5 2-2 4 4 M15.5 9.5h.1',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v5 M12 7.5v.1',
  italic: 'M10 5h7 M7 19h7 M14 5l-4 14',
  junk: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M5.6 5.6l12.8 12.8',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2 M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2',
  list: 'M8 6h12 M8 12h12 M8 18h12 M4 6h.1 M4 12h.1 M4 18h.1',
  'list-numbered':
    'M10 6h10 M10 12h10 M10 18h10 M4 4.5l1.5-.5v4 M4 8h3 M4 14.5c.5-1.5 3-1 2.5.5L4 18h3',
  lock: 'M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3',
  mail: 'M3 6h18v12H3z M3 7l9 7 9-7',
  menu: 'M4 6h16 M4 12h16 M4 18h16',
  more: 'M5 12h.1 M12 12h.1 M19 12h.1',
  move: 'M3 6h6l2 2h10v11H3z M9 13.5h7 M13.5 11l2.5 2.5-2.5 2.5',
  'mail-open': 'M3 10l9-6 9 6v10H3z M3 10l9 6 9-6',
  open: 'M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6',
  paperclip:
    'M20 11l-8.5 8.5a5 5 0 0 1-7-7L13 4a3.3 3.3 0 0 1 4.7 4.7L9.5 17a1.7 1.7 0 0 1-2.4-2.4L14.5 7',
  pdf: 'M6 3h8l4 4v14H6z M14 3v4h4 M9 13h6 M9 17h3',
  pen: 'M4 20l1-4L16 5l3 3L8 19z',
  people: 'M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-4 4-6 8-6s8 2 8 6',
  plus: 'M12 5v14 M5 12h14',
  presentation: 'M3 5h18v12H3z M12 17v4 M8 21h8',
  plain: 'M5 5h12 M11 5l-1.5 8 M8.5 19h3 M4 4l16 16',
  quote: 'M5 5v14 M10 8h10 M10 12h10 M10 16h6',
  redo: 'M20 12H8a4 4 0 0 0 0 8h4 M16 8l4 4-4 4',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6 M20 4v4h-4',
  reply: 'M10 6l-6 6 6 6 M4 12h11a5 5 0 0 1 5 5v2',
  'reply-all': 'M12 6l-6 6 6 6 M6 12h10a4 4 0 0 1 4 4v3 M7 7l-5 5 5 5',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z M16.5 16.5 21 21',
  shield: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z M9 12l2 2 4-4',
  spreadsheet: 'M4 4h16v16H4z M4 9.5h16 M4 15h16 M10 4v16',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z',
  strike:
    'M4 12h16 M16.5 8c-.5-2-2.5-3-4.5-3-2.5 0-4.5 1.2-4.5 3.5 0 1.5 1 2.5 2.5 3.5 M7.5 16c.5 2 2.5 3 4.5 3 2.5 0 4.5-1.2 4.5-3.5 0-1-.3-1.7-1-2.5',
  task: 'M4 4h16v16H4z M8 12l3 3 5-6',
  text: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h3',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13',
  underline: 'M7 4v7a5 5 0 0 0 10 0V4 M5 20h14',
  undo: 'M4 12h12a4 4 0 0 1 0 8h-4 M8 8l-4 4 4 4',
  upload: 'M12 20V8 M7 13l5-5 5 5 M5 4h14',
} as const;

export type IconName = keyof typeof PATHS;

/** Icône décorative : le libellé, visible ou masqué, est toujours dit en texte à côté. */
export function Icon({
  name,
  size = 20,
  filled = false,
  className,
}: {
  name: IconName;
  size?: number;
  /** Forme pleine : un état allumé (étoile d'un favori). */
  filled?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={filled ? 'currentColor' : 'none'}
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
