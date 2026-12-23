import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from './class-names.ts';

export interface DropZoneProps {
  /**
   * Reçoit le DataTransfer du dépôt (à lire tout de suite, avant toute attente) et l'élément visé, qui peut
   * être un dossier de la liste.
   */
  onDrop: (data: DataTransfer, target: Element) => void;
  /** Consigne affichée en permanence ; absente, rien n'est affiché au repos. */
  hint?: string;
  /** Texte affiché pendant le survol : l'état ne repose pas sur la couleur seule. */
  activeLabel: string;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
}

const carriesFiles = (event: Event) =>
  Array.from((event as DragEvent).dataTransfer?.types ?? []).includes('Files');

/**
 * Zone de dépôt de fichiers. Elle n'est ni focusable ni un bouton : les boutons de téléversement
 * sont l'alternative au glisser (WCAG 2.5.7). Un dépôt à côté ne fait pas ouvrir le fichier.
 */
export function DropZone({
  onDrop,
  hint,
  activeLabel,
  disabled = false,
  children,
  className,
}: DropZoneProps) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);

  useEffect(() => {
    const stop = (event: Event) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  const reset = () => {
    depth.current = 0;
    setActive(false);
  };

  return (
    // Le dépôt n'a pas d'équivalent clavier sur la zone elle-même : les boutons en tiennent lieu.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      data-active={active || undefined}
      className={cx(
        'relative rounded-md border-2 border-transparent',
        active && 'border-dashed border-accent bg-surface',
        className,
      )}
      onDragEnter={(event) => {
        if (disabled || !carriesFiles(event.nativeEvent)) return;
        event.preventDefault();
        depth.current += 1;
        setActive(true);
      }}
      onDragOver={(event) => {
        if (disabled || !carriesFiles(event.nativeEvent)) return;
        event.preventDefault();
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setActive(false);
      }}
      onDrop={(event) => {
        if (!carriesFiles(event.nativeEvent)) return;
        event.preventDefault();
        reset();
        if (!disabled) onDrop(event.dataTransfer, event.target as Element);
      }}
    >
      {children}
      {hint !== undefined && <p className="px-3 py-2 text-sm text-muted">{hint}</p>}
      {active && (
        <p className="absolute inset-x-0 top-0 rounded-md bg-surface px-3 py-2 text-center font-medium">
          {activeLabel}
        </p>
      )}
    </div>
  );
}
