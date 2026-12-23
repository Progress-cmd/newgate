// Glisser des éléments vers un dossier (D-102). « Déplacer » en est l'équivalent au clavier (WCAG 2.5.7).
// Ce qui se saisit porte `data-node`, les dossiers visés `data-drop-folder`.
import { type DragEvent, useState } from 'react';

/** Marque d'un glissement interne : aucun nom ni identifiant ne sort de la page. */
const INTERNAL = 'application/x-newgate-nodes';

const folderAt = (target: EventTarget): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>('[data-drop-folder]')?.dataset.dropFolder ?? null)
    : null;

/** Dossier de la liste sous ce point ; nul ailleurs. */
export const dropFolderOf = folderAt;

export interface DragOptions<T> {
  /** Éléments entraînés quand celui-ci est saisi : la sélection s'il en est, sinon lui seul. */
  grab: (id: string) => readonly T[];
  /** Vrai si ces éléments peuvent aller dans ce dossier. */
  accepts: (items: readonly T[], folderId: string) => boolean;
  /** Texte montré sous le pointeur pour plusieurs éléments. */
  label: (count: number) => string;
  onMove: (items: readonly T[], folderId: string) => void;
  /** Les fichiers de l'appareil se déposent aussi sur ces dossiers. */
  files?: boolean;
}

/** `handlers` se posent sur un conteneur, ou sur celui de la liste et celui des dossiers. */
export function useDragToFolder<T>({
  grab,
  accepts,
  label,
  onMove,
  files = false,
}: DragOptions<T>) {
  const [dragged, setDragged] = useState<readonly T[] | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const end = () => {
    setDragged(null);
    setOver(null);
  };
  return {
    /** Dossier où le dépôt se ferait. */
    over,
    handlers: {
      onDragStart: (event: DragEvent) => {
        const id =
          event.target instanceof Element
            ? event.target.closest<HTMLElement>('[data-node]')?.dataset.node
            : undefined;
        const nodes = id === undefined ? [] : grab(id);
        if (nodes.length === 0) return;
        // Le lien d'un nom se glisse aussi de lui-même : son adresse n'est pas emportée.
        event.dataTransfer.clearData();
        event.dataTransfer.setData(INTERNAL, '1');
        event.dataTransfer.effectAllowed = 'move';
        if (nodes.length > 1) {
          const badge = document.createElement('div');
          badge.textContent = label(nodes.length);
          badge.className =
            'fixed -top-20 start-0 rounded-md bg-accent px-3 py-2 text-md font-medium text-accent-text';
          document.body.append(badge);
          event.dataTransfer.setDragImage(badge, 0, 0);
          setTimeout(() => {
            badge.remove();
          });
        }
        setDragged(nodes);
      },
      onDragOver: (event: DragEvent) => {
        const folder = folderAt(event.target);
        if (dragged === null) {
          // Fichiers de l'appareil : la zone de dépôt décide, on ne fait que montrer le dossier visé.
          if (files && event.dataTransfer.types.includes('Files')) setOver(folder);
          return;
        }
        if (folder === null || !accepts(dragged, folder)) {
          setOver(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setOver(folder);
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        const to = event.relatedTarget;
        if (!(to instanceof Node) || !event.currentTarget.contains(to)) setOver(null);
      },
      onDrop: (event: DragEvent) => {
        const folder = folderAt(event.target);
        const nodes = dragged;
        end();
        if (nodes === null) return;
        event.preventDefault();
        if (folder !== null && accepts(nodes, folder)) onMove(nodes, folder);
      },
      onDragEnd: end,
    },
  };
}
