import type { MouseEvent, ReactNode } from 'react';

export interface SkipLinkProps {
  /** Identifiant de l'élément qui reçoit le focus (le contenu principal). */
  targetId: string;
  children: ReactNode;
}

/** Lien d'évitement (RGAA 12.7) : invisible jusqu'à ce qu'il reçoive le focus. */
export function SkipLink({ targetId, children }: SkipLinkProps) {
  function moveFocus(event: MouseEvent<HTMLAnchorElement>) {
    const target = document.getElementById(targetId);
    if (target === null) return;
    // Pas de navigation par ancre : le routeur garde l'URL, le focus va au contenu.
    event.preventDefault();
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus();
  }

  return (
    <a
      href={`#${targetId}`}
      onClick={moveFocus}
      className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-bg focus:px-4 focus:py-2 focus:text-text"
    >
      {children}
    </a>
  );
}
