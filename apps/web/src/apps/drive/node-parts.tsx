// Morceaux communs à la liste et à la grille : le nom qui ouvre, la case, l'étoile, le bouton d'actions.
import { cx, Icon, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { typeOf } from './icons.tsx';
import type { OpenTarget } from './node-actions.ts';

/** Ce qu'une ligne ou une carte peut demander à sa page. Fonctions d'identité constante. */
export interface NodeHandlers {
  onCheck: (id: string, extend: boolean) => void;
  onStar: (id: string) => void;
  /** Le bouton « ⋯ », avec sa place dans la fenêtre. */
  onMenu: (id: string, button: HTMLElement) => void;
}

const HIDDEN_UNTIL =
  'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100';

const NAME =
  'min-h-6 rounded-sm text-start text-text underline-offset-4 [overflow-wrap:anywhere] hover:underline';

/** Nom d'un élément. Le clic remonte à la page (`data-opens`), qui sait s'il ouvre ou s'il sélectionne. */
export function NodeName({
  node,
  target,
  className,
}: {
  node: DriveNode;
  target: OpenTarget;
  className?: string;
}) {
  const { t } = useTranslation();
  const classes = cx(NAME, className);
  return (
    <>
      {target === 'folder' ? (
        <Link
          to="/drive/$folderId"
          params={{ folderId: node.nodeId }}
          data-opens=""
          data-name=""
          className={classes}
        >
          {node.name}
        </Link>
      ) : target === 'editor' ? (
        <Link
          to="/drive/edit/$fileId"
          params={{ fileId: node.nodeId }}
          data-opens=""
          data-name=""
          className={classes}
        >
          {node.name}
        </Link>
      ) : target === 'viewer' ? (
        <button
          type="button"
          aria-haspopup="dialog"
          data-opens=""
          data-name=""
          data-preview-for={node.nodeId}
          className={classes}
        >
          {node.name}
        </button>
      ) : (
        <span data-name="" className={cx('[overflow-wrap:anywhere]', className)}>
          {node.name}
        </span>
      )}
      <VisuallyHidden>, {t(`drive.type.${typeOf(node)}`)}</VisuallyHidden>
      {node.shared && (
        <span className="ms-2 inline-flex items-center gap-1 align-middle text-sm whitespace-nowrap text-muted">
          <Icon name="people" size={16} />
          {t('drive.sharing.shared')}
        </span>
      )}
    </>
  );
}

export function SelectBox({
  node,
  checked,
  quiet = false,
  onCheck,
}: {
  node: DriveNode;
  checked: boolean;
  /** Visible au survol, au focus, ou dès qu'une sélection existe. */
  quiet?: boolean;
  onCheck: NodeHandlers['onCheck'];
}) {
  const { t } = useTranslation();
  return (
    <input
      type="checkbox"
      data-control=""
      checked={checked}
      aria-label={t('drive.selection.select', { name: node.name })}
      className={cx(
        'block size-6 cursor-pointer accent-accent',
        quiet && !checked && `${HIDDEN_UNTIL} group-data-selecting/nodes:opacity-100`,
      )}
      onChange={(event) => {
        // Un clic, donc, dont on lit la touche Maj.
        onCheck(node.nodeId, (event.nativeEvent as MouseEvent).shiftKey);
      }}
    />
  );
}

export function StarButton({
  node,
  onStar,
  className,
}: {
  node: DriveNode;
  onStar: NodeHandlers['onStar'];
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-control=""
      aria-pressed={node.favorite}
      className={cx(
        'grid size-9 place-items-center rounded-md pointer-coarse:size-11 hover:bg-tint',
        node.favorite ? 'text-star' : `text-muted ${HIDDEN_UNTIL}`,
        className,
      )}
      onClick={() => {
        onStar(node.nodeId);
      }}
    >
      <Icon name="star" size={18} filled={node.favorite} />
      <VisuallyHidden>{t('drive.favorite.toggle', { name: node.name })}</VisuallyHidden>
    </button>
  );
}

export function MenuButton({
  node,
  open,
  onMenu,
}: {
  node: DriveNode;
  open: boolean;
  onMenu: NodeHandlers['onMenu'];
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      data-control=""
      data-actions-for={node.nodeId}
      aria-haspopup="menu"
      aria-expanded={open}
      className="grid size-9 shrink-0 place-items-center pointer-coarse:size-11 rounded-md text-text hover:bg-tint"
      onClick={(event) => {
        onMenu(node.nodeId, event.currentTarget);
      }}
    >
      <Icon name="more" className="stroke-3" />
      <VisuallyHidden>{t('drive.actionsFor', { name: node.name })}</VisuallyHidden>
    </button>
  );
}
