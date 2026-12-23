import { cx, VisuallyHidden } from '@newgate/ui';
import type { ReactNode } from 'react';

/** Type propre à l'agenda : un fichier ou un texte tiré d'ailleurs n'y est pas pris. */
export const DRAG_TYPE = 'application/x-newgate-event';

/** Bouton d'un événement dans une vue, bordé de la couleur de son agenda (texte toujours en clair). */
export function EventChip({
  color,
  calendarName,
  compact = false,
  dragKey,
  dragDay,
  onOpen,
  children,
}: {
  color: string | null;
  /** Nom de l'agenda, lu par les lecteurs d'écran : la couleur seule ne suffit pas (WCAG 1.4.1). */
  calendarName: string | undefined;
  compact?: boolean;
  /** Se tire vers un autre jour (vue mois). */
  dragKey?: string | undefined;
  /** Jour d'où on la tire : un événement de plusieurs jours a une pastille par jour. */
  dragDay?: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      draggable={dragKey !== undefined}
      onDragStart={(event) => {
        if (dragKey === undefined) return;
        event.dataTransfer.setData(DRAG_TYPE, dragKey);
        event.dataTransfer.setData(`${DRAG_TYPE}-day`, dragDay ?? '');
        event.dataTransfer.effectAllowed = 'move';
      }}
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
