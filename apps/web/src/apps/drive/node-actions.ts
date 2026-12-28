// Ce qu'on peut faire d'un élément : source unique du menu « ⋯ », du clic droit, du panneau de détails et de
// la barre de sélection. Le serveur refuse de toute façon ce qui n'est pas permis.
import type { IconName } from '@newgate/ui';
import type { DriveAccess, DriveNode } from '../../lib/api.ts';
import { isEditable, isEditableText } from './editable.ts';
import { hasProtectableFormat } from './protectable.ts';
import {
  archivable,
  extractable,
  type Availability,
  scanPresentation,
  type UnavailableReason,
} from './scan-status.tsx';

export type NodeActionId =
  | 'open'
  | 'edit'
  | 'download'
  | 'archive'
  | 'share'
  | 'copy'
  | 'extract'
  | 'compress'
  | 'protect'
  | 'unprotect'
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

/** Ce que cette instance sait faire, et où l'on est. */
export interface NodeActionContext {
  /** Un éditeur Office (D-85). */
  editor: boolean;
  /** Une visionneuse (D-94). */
  previewable: boolean;
  /**
   * Ce que la personne peut faire du dossier affiché ; absent hors d'un dossier. Ce qu'un autre lui partage ne se range
   * que dans un dossier où elle peut écrire (D-123).
   */
  within?: DriveAccess | undefined;
}

/** À soi, ou dans un dossier d'un autre où l'on peut écrire. */
export const organizable = (node: DriveNode, { within }: NodeActionContext) =>
  node.owner === null || within === 'editor';

/** Où mène l'ouverture d'un élément ; nul quand rien ne l'ouvre. */
export type OpenTarget = 'folder' | 'editor' | 'viewer' | null;

export function openTarget(node: DriveNode, context: NodeActionContext): OpenTarget {
  if (node.kind !== 'file') return 'folder';
  // Protégé par mot de passe, il ne s'ouvre pas ici : la visionneuse le dit.
  if (context.editor && isEditable(node) && !node.locked && scanPresentation(node.scan).editor)
    return 'editor';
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
/** Un ZIP gardé dans Fichiers, chiffré ou non (D-113, D-114). */
const COMPRESS: NodeAction = { id: 'compress', label: 'drive.compress', icon: 'archive' };
const PROTECT: NodeAction = { id: 'protect', label: 'drive.protect.action', icon: 'lock' };
const isZip = (node: DriveNode) => node.kind === 'file' && /\.zip$/i.test(node.name);
const SHARE: NodeAction = { id: 'share', label: 'drive.share', icon: 'people' };
const COPY: NodeAction = { id: 'copy', label: 'drive.copy', icon: 'copy' };
const TRASH: NodeAction = { id: 'trash', label: 'drive.trash', icon: 'trash' };

const blocked = (available: Availability) =>
  available.ok ? {} : { unavailable: available.reason };

export function nodeActions(node: DriveNode, context: NodeActionContext): NodeAction[] {
  const mine = node.owner === null;
  const organize = organizable(node, context);
  const share = {
    ...SHARE,
    // Déjà partagé, un fichier refusé depuis doit pouvoir être retiré à quelqu'un.
    ...(node.shared ? {} : blocked(archivable(node.scan))),
  };
  const actions: NodeAction[] = [];
  const target = openTarget(node, context);
  if (target === 'viewer') {
    // Le menu ne promet pas un aperçu impossible ; le nom, lui, mène à l'explication.
    if (node.preview !== null) {
      actions.push({ id: 'open', label: 'drive.viewer.open', icon: 'open' });
    }
  } else if (target !== null) actions.push({ id: 'open', label: 'drive.open', icon: 'open' });
  if (isEditableText(node)) actions.push({ id: 'edit', label: 'drive.text.edit', icon: 'pen' });
  if (node.kind === 'file') {
    const { download, canRelease } = scanPresentation(node.scan);
    actions.push({
      id: 'download',
      label: 'drive.download',
      icon: 'download',
      ...(download.ok ? {} : { unavailable: download.reason }),
    });
    if (mine) actions.push(share);
    if (canRelease) actions.push({ id: 'release', label: 'drive.scan.release', icon: 'shield' });
    if (isZip(node) && organize) {
      actions.push({
        id: 'extract',
        label: 'drive.extract',
        icon: 'folder',
        ...blocked(extractable(node.scan)),
      });
    }
    if (node.locked && hasProtectableFormat(node.name) && organize) {
      actions.push({
        id: 'unprotect',
        label: 'drive.unprotect.action',
        icon: 'lock',
        ...blocked(extractable(node.scan)),
      });
    }
    // Une ancienne version peut contenir ce qui a été retiré avant de partager (D-123).
    if (node.access !== 'viewer') {
      actions.push({ id: 'versions', label: 'drive.versions.open', icon: 'clock' });
    }
  } else actions.push(ARCHIVE, ...(mine ? [share] : []));
  if (organize) actions.push({ id: 'rename', label: 'drive.rename', icon: 'pen' }, MOVE);
  if (!mine) actions.push({ ...COPY, ...blocked(archivable(node.scan)) });
  if (organize) {
    // Un ZIP l'est déjà ; le protéger garde son sens.
    for (const action of isZip(node) ? [PROTECT] : [COMPRESS, PROTECT]) {
      actions.push({ ...action, ...blocked(archivable(node.scan)) });
    }
  }
  if (mine) actions.push(favorite(node.favorite));
  actions.push({ id: 'details', label: 'drive.details.open', icon: 'info' });
  if (organize) actions.push(TRASH);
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
  if (!nodes.every((n) => organizable(n, context))) return [ARCHIVE];
  const mine = nodes.every((n) => n.owner === null);
  return [
    ARCHIVE,
    MOVE,
    COMPRESS,
    PROTECT,
    ...(mine ? [favorite(nodes.every((n) => n.favorite))] : []),
    TRASH,
  ];
}
