import { type ReactNode, useState } from 'react';
import { VisuallyHidden } from './visually-hidden.tsx';

export interface BreadcrumbItem {
  id: string;
  label: string;
  /** Absent pour l'élément courant (le dernier). */
  href?: string;
}

export interface BreadcrumbProps {
  /** Nom de la navigation (« Fil d'Ariane »). */
  label: string;
  /** Du plus haut au courant ; le dernier est la page actuelle. */
  items: readonly BreadcrumbItem[];
  /** Nom du bouton qui déplie un chemin replié. */
  expandLabel: string;
  /** Au-delà, le milieu du chemin est replié derrière un bouton. */
  maxVisible?: number;
  /** Rendu d'un lien (lien du routeur) ; `<a>` par défaut. */
  renderLink?: (item: BreadcrumbItem & { href: string }, className: string) => ReactNode;
}

const LINK = 'inline-block min-h-6 rounded-sm text-accent underline-offset-4 hover:underline';

function Separator() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      className="shrink-0 text-muted rtl:rotate-180"
    >
      <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

/** Fil d'Ariane : liens vers les ancêtres, page courante en texte (aria-current). */
export function Breadcrumb({
  label,
  items,
  expandLabel,
  maxVisible = 4,
  renderLink = (item, className) => (
    <a href={item.href} className={className}>
      {item.label}
    </a>
  ),
}: BreadcrumbProps) {
  const [expanded, setExpanded] = useState(false);
  const collapse = !expanded && items.length > maxVisible;
  const head = items[0];
  const shown = collapse ? items.slice(items.length - (maxVisible - 1)) : items.slice(1);
  const last = items.length - 1;

  const crumb = (item: BreadcrumbItem, index: number) =>
    index === last || item.href === undefined ? (
      <span aria-current={index === last ? 'page' : undefined} className="font-medium">
        {item.label}
      </span>
    ) : (
      renderLink({ ...item, href: item.href }, LINK)
    );

  return (
    <nav aria-label={label}>
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-2 text-md">
        {head !== undefined && <li className="flex items-center gap-1">{crumb(head, 0)}</li>}
        {collapse && (
          <li className="flex items-center gap-1">
            <Separator />
            <button
              type="button"
              className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm px-1 text-accent hover:bg-surface"
              onClick={() => {
                setExpanded(true);
              }}
            >
              <span aria-hidden="true">…</span>
              <VisuallyHidden>{expandLabel}</VisuallyHidden>
            </button>
          </li>
        )}
        {shown.map((item) => {
          const index = items.indexOf(item);
          return (
            <li key={item.id} className="flex min-w-0 items-center gap-1 [overflow-wrap:anywhere]">
              <Separator />
              {crumb(item, index)}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
