import { cx, Icon, VisuallyHidden } from '@newgate/ui';
import { memo, type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { formatBytes, formatDate } from '../../lib/format.ts';
import { TypeIcon } from './icons.tsx';
import type { OpenTarget } from './node-actions.ts';
import { MenuButton, type NodeHandlers, NodeName, SelectBox, StarButton } from './node-parts.tsx';
import { ScanMention, scanPresentation } from './scan-status.tsx';
import type { Sort, SortKey } from './sort.ts';

export interface NodeViewProps extends NodeHandlers {
  /** Nom de la liste. */
  caption: string;
  busy: boolean;
  nodes: readonly DriveNode[];
  selected: ReadonlySet<string>;
  targetOf: (node: DriveNode) => OpenTarget;
  /** Chemin affiché sous le nom, pour une liste venue de plusieurs dossiers. */
  whereOf?: (node: DriveNode) => string;
  /** Élément dont le menu est ouvert. */
  menuFor: string | null;
  /** Dossier survolé par un glissement. */
  dropOn: string | null;
  draggable: boolean;
}

export interface NodeListProps extends NodeViewProps {
  onCheckAll: () => void;
  /** Tri en cours ; absent quand l'ordre est fixé par la page. */
  sort?: Sort;
  onSort?: (key: SortKey) => void;
  /** Corbeille : la date de mise à la corbeille, et cette commande à la place des étoiles et des menus. */
  trashAction?: (node: DriveNode) => ReactNode;
}

const CELL = 'px-2 py-1.5 align-middle max-sm:py-2.5';

/** Fichiers en tableau : le nom est l'en-tête de sa ligne, lu avec chaque cellule. */
export function NodeList({
  caption,
  busy,
  nodes,
  selected,
  targetOf,
  whereOf,
  menuFor,
  dropOn,
  draggable,
  onCheckAll,
  sort,
  onSort,
  trashAction,
  ...handlers
}: NodeListProps) {
  const { t } = useTranslation();
  const all = useRef<HTMLInputElement>(null);
  const some = selected.size > 0 && selected.size < nodes.length;
  useEffect(() => {
    if (all.current !== null) all.current.indeterminate = some;
  }, [some]);
  const trash = trashAction !== undefined;
  const header = (key: SortKey, label: string, className?: string) => (
    <th
      scope="col"
      aria-sort={
        sort?.key === key ? (sort.order === 'asc' ? 'ascending' : 'descending') : undefined
      }
      className={cx(CELL, 'text-start font-semibold', className)}
    >
      {sort === undefined ? (
        label
      ) : (
        <button
          type="button"
          className="min-h-8 rounded-sm px-1 hover:text-text"
          onClick={() => {
            onSort?.(key);
          }}
        >
          {label}
          {sort.key === key && <span aria-hidden="true">{sort.order === 'asc' ? ' ↑' : ' ↓'}</span>}
        </button>
      )}
    </th>
  );
  return (
    <table
      aria-busy={busy}
      className="w-full border-collapse text-start text-md"
      data-selecting={selected.size > 0 || undefined}
    >
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr className="border-b border-border text-sm text-muted">
          <th scope="col" className="w-10 px-2">
            <input
              ref={all}
              type="checkbox"
              className="block size-6 cursor-pointer accent-accent"
              checked={nodes.length > 0 && selected.size === nodes.length}
              aria-label={t('drive.selection.all')}
              onChange={onCheckAll}
            />
          </th>
          {header('name', t('drive.columns.name'))}
          {!trash && (
            <th scope="col" className="hidden w-12 sm:table-cell">
              <VisuallyHidden>{t('drive.favorites')}</VisuallyHidden>
            </th>
          )}
          {header(
            'modified',
            t(trash ? 'drive.columns.trashed' : 'drive.columns.modified'),
            'hidden whitespace-nowrap md:table-cell',
          )}
          {!trash &&
            header('size', t('drive.columns.size'), 'hidden whitespace-nowrap sm:table-cell')}
          <th scope="col" className="w-12">
            <VisuallyHidden>{t('drive.columns.actions')}</VisuallyHidden>
          </th>
        </tr>
      </thead>
      <tbody>
        {nodes.map((node) => (
          <NodeRow
            key={node.nodeId}
            node={node}
            checked={selected.has(node.nodeId)}
            target={targetOf(node)}
            where={whereOf?.(node)}
            menuOpen={menuFor === node.nodeId}
            dropHere={dropOn === node.nodeId}
            draggable={draggable}
            onCheck={handlers.onCheck}
            onStar={handlers.onStar}
            onMenu={handlers.onMenu}
            trashAction={trashAction}
          />
        ))}
      </tbody>
    </table>
  );
}

const NodeRow = memo(function NodeRow({
  node,
  checked,
  target,
  where,
  menuOpen,
  dropHere,
  draggable,
  trashAction,
  onCheck,
  onStar,
  onMenu,
}: NodeHandlers & {
  node: DriveNode;
  checked: boolean;
  target: OpenTarget;
  where: string | undefined;
  menuOpen: boolean;
  dropHere: boolean;
  draggable: boolean;
  trashAction: ((node: DriveNode) => ReactNode) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const mention = scanPresentation(node.scan).mention;
  const trash = trashAction !== undefined;
  const at = trash ? (node.trashedAt ?? node.updatedAt) : node.updatedAt;
  const date = formatDate(at, i18n.language);
  const size = node.kind === 'file' ? formatBytes(node.sizeBytes, i18n.language) : null;
  return (
    <tr
      data-node={node.nodeId}
      data-drop-folder={!trash && node.kind === 'folder' ? node.nodeId : undefined}
      draggable={draggable}
      className={cx(
        'group border-b border-border',
        checked ? 'bg-tint' : 'hover:bg-surface',
        dropHere && 'outline-2 -outline-offset-2 outline-accent',
      )}
    >
      <td className="px-2">
        <SelectBox node={node} checked={checked} onCheck={onCheck} />
      </td>
      <th scope="row" className={cx(CELL, 'text-start font-normal')}>
        <span className="flex items-center gap-3">
          <TypeIcon node={node} />
          <span className="min-w-0">
            <NodeName node={node} target={target} />
            {node.favorite && (
              <span className="ms-1 inline-block align-text-bottom text-star sm:hidden">
                <Icon name="star" size={16} filled />
                <VisuallyHidden>, {t('drive.favorite.on')}</VisuallyHidden>
              </span>
            )}
            {mention !== null && (
              <span className="mt-1 block">
                <ScanMention scan={node.scan} />
              </span>
            )}
            {where !== undefined && <span className="block text-sm text-muted">{where}</span>}
            {/* Colonnes masquées sur petit écran : la date et la taille passent sous le nom. */}
            <span className="block text-sm text-muted md:hidden">
              <time dateTime={at}>
                {t(trash ? 'drive.trashPage.trashedAt' : 'drive.modifiedAt', { date })}
              </time>
              {size !== null && <span className="sm:hidden"> · {size}</span>}
            </span>
          </span>
        </span>
      </th>
      {!trash && (
        <td className="hidden sm:table-cell">
          <StarButton node={node} onStar={onStar} />
        </td>
      )}
      <td className={cx(CELL, 'hidden text-sm whitespace-nowrap text-muted md:table-cell')}>
        <time dateTime={at}>{date}</time>
      </td>
      {!trash && (
        <td className={cx(CELL, 'hidden text-sm whitespace-nowrap text-muted sm:table-cell')}>
          {size ?? (
            <>
              <span aria-hidden="true">—</span>
              <VisuallyHidden>{t('drive.noSize')}</VisuallyHidden>
            </>
          )}
        </td>
      )}
      <td className="py-1 text-end">
        {trashAction === undefined ? (
          <MenuButton node={node} open={menuOpen} onMenu={onMenu} />
        ) : (
          trashAction(node)
        )}
      </td>
    </tr>
  );
});
