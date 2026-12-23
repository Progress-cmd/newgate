// Glisser des éléments vers un dossier de la liste ou du fil d'Ariane (D-102). « Déplacer » en est
// l'équivalent au clavier (WCAG 2.5.7). Les dossiers visés portent `data-drop-folder`.
import { type DragEvent, useState } from 'react';
import type { DriveNode } from '../../lib/api.ts';

/** Marque d'un glissement interne : aucun nom ni identifiant ne sort de la page. */
const INTERNAL = 'application/x-newgate-nodes';

const folderAt = (target: EventTarget): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>('[data-drop-folder]')?.dataset.dropFolder ?? null)
    : null;

/** Dossier de la liste sous ce point ; nul ailleurs. */
export const dropFolderOf = folderAt;

export interface NodeDragOptions {
  /** Éléments entraînés quand celui-ci est saisi : la sélection s'il en est, sinon lui seul. */
  grab: (id: string) => readonly DriveNode[];
  /** Identifiants des dossiers au-dessus de celui-ci. */
  above: (folderId: string) => readonly string[];
  /** Texte montré sous le pointeur pour plusieurs éléments. */
  label: (count: number) => string;
  onMove: (nodes: readonly DriveNode[], folderId: string) => void;
}

export function useNodeDrag({ grab, above, label, onMove }: NodeDragOptions) {
  const [dragged, setDragged] = useState<readonly DriveNode[] | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const accepts = (folderId: string, nodes: readonly DriveNode[]) => {
    const line = new Set([folderId, ...above(folderId)]);
    return nodes.every((n) => !line.has(n.nodeId)) && nodes.some((n) => n.parentId !== folderId);
  };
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
          if (event.dataTransfer.types.includes('Files')) setOver(folder);
          return;
        }
        if (folder === null || !accepts(folder, dragged)) {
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
        if (folder !== null && accepts(folder, nodes)) {
          // Ceux qui y sont déjà restent où ils sont.
          onMove(
            nodes.filter((n) => n.parentId !== folder),
            folder,
          );
        }
      },
      onDragEnd: end,
    },
  };
}
