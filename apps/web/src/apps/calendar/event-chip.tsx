import { cx, VisuallyHidden } from '@newgate/ui';
import type { ReactNode } from 'react';

/** Bouton d'un événement dans une vue, bordé de la couleur de son agenda (texte toujours en clair). */
export function EventChip({
  color,
  calendarName,
  compact = false,
  onOpen,
  children,
}: {
  color: string | null;
  /** Nom de l'agenda, lu par les lecteurs d'écran : la couleur seule ne suffit pas (WCAG 1.4.1). */
  calendarName: string | undefined;
  compact?: boolean;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cx(
        'block w-full min-w-0 overflow-hidden rounded-sm border-s-4 border-accent bg-surface px-1 text-start text-xs text-text hover:bg-bg',
        compact ? 'min-h-6 truncate' : 'h-full',
      )}
      style={color === null ? undefined : { borderInlineStartColor: color }}
    >
      {children}
      {calendarName !== undefined && <VisuallyHidden>, {calendarName}</VisuallyHidden>}
    </button>
  );
}
