// Ce qu'on peut faire d'un élément : source unique du menu « ⋯ », du clic droit, du panneau de détails et de
// la barre de sélection. Le serveur refuse de toute façon ce qui n'est pas permis.
import type { IconName } from '@newgate/ui';
import type { DriveNode } from '../../lib/api.ts';
import { isEditable } from './editable.ts';
import { scanPresentation, type UnavailableReason } from './scan-status.tsx';

export type NodeActionId =
  | 'open'
  | 'download'
  | 'archive'
  | 'release'
  | 'versions'
  | 'rename'
  | 'move'
  | 'favorite'
  | 'unfavorite'
  | 'details'
  | 'trash';

export interface NodeAction {
  id: NodeActionId;
  /** Clé du libellé. */
  label: string;
  icon: IconName;
  /** Pourquoi l'action est indisponible (clé de `drive.scan.reason.*`) : l'entrée reste, et le dit. */
  unavailable?: UnavailableReason;
}

/** Ce que cette instance sait faire. */
export interface NodeActionContext {
  /** Un éditeur Office (D-85). */
  editor: boolean;
  /** Une visionneuse (D-94). */
  previewable: boolean;
}

/** Où mène l'ouverture d'un élément ; nul quand rien ne l'ouvre. */
export type OpenTarget = 'folder' | 'editor' | 'viewer' | null;

export function openTarget(node: DriveNode, context: NodeActionContext): OpenTarget {
  if (node.kind !== 'file') return 'folder';
  if (context.editor && isEditable(node) && scanPresentation(node.scan).editor) return 'editor';
  // Tout fichier : la visionneuse dit pourquoi quand elle ne peut pas l'afficher.
  return context.previewable ? 'viewer' : null;
}

const favorite = (on: boolean): NodeAction =>
  on
    ? { id: 'unfavorite', label: 'drive.favorite.remove', icon: 'star' }
    : { id: 'favorite', label: 'drive.favorite.add', icon: 'star' };
const MOVE: NodeAction = { id: 'move', label: 'drive.move', icon: 'move' };
/** Un dossier ou plusieurs éléments, en un fichier ZIP. */
const ARCHIVE: NodeAction = {
  id: 'archive',
  label: 'drive.archive.action',
  icon: 'download',
};
const TRASH: NodeAction = { id: 'trash', label: 'drive.trash', icon: 'trash' };

export function nodeActions(node: DriveNode, context: NodeActionContext): NodeAction[] {
  const actions: NodeAction[] = [];
  const target = openTarget(node, context);
  if (target === 'viewer') {
    // Le menu ne promet pas un aperçu impossible ; le nom, lui, mène à l'explication.
    if (node.preview !== null) {
      actions.push({ id: 'open', label: 'drive.viewer.open', icon: 'open' });
    }
  } else if (target !== null) actions.push({ id: 'open', label: 'drive.open', icon: 'open' });
  if (node.kind === 'file') {
    const { download, canRelease } = scanPresentation(node.scan);
    actions.push({
      id: 'download',
      label: 'drive.download',
      icon: 'download',
      ...(download.ok ? {} : { unavailable: download.reason }),
    });
    if (canRelease) actions.push({ id: 'release', label: 'drive.scan.release', icon: 'shield' });
    actions.push({ id: 'versions', label: 'drive.versions.open', icon: 'clock' });
  } else actions.push(ARCHIVE);
  actions.push(
    { id: 'rename', label: 'drive.rename', icon: 'pen' },
    MOVE,
    favorite(node.favorite),
    { id: 'details', label: 'drive.details.open', icon: 'info' },
    TRASH,
  );
  return actions;
}

/** Actions d'une sélection : celles de l'élément s'il est seul, sinon celles qui valent pour plusieurs. */
export function selectionActions(
  nodes: readonly DriveNode[],
  context: NodeActionContext,
): NodeAction[] {
  const [first] = nodes;
  if (first === undefined) return [];
  if (nodes.length === 1) return nodeActions(first, context);
  return [ARCHIVE, MOVE, favorite(nodes.every((n) => n.favorite)), TRASH];
}
