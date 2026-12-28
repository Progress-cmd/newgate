import { cx } from '@newgate/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { TypeIcon } from './icons.tsx';
import type { OpenTarget } from './node-actions.ts';
import type { NodeViewProps } from './node-list.tsx';
import { MenuButton, type NodeHandlers, NodeName, SelectBox, StarButton } from './node-parts.tsx';
import { ScanLine } from './scan-status.tsx';

/** Fichiers en cartes : les dossiers d'abord, puis les fichiers. */
export function NodeGrid({
  caption,
  busy,
  nodes,
  selected,
  targetOf,
  whereOf,
  menuFor,
  dropOn,
  draggable,
  showSharing = false,
  ...handlers
}: NodeViewProps) {
  const { t } = useTranslation();
  const groups = [
    { label: t('drive.view.folders'), items: nodes.filter((n) => n.kind !== 'file') },
    { label: t('drive.view.files'), items: nodes.filter((n) => n.kind === 'file') },
  ].filter((group) => group.items.length > 0);
  return (
    <div
      role="group"
      aria-label={caption}
      aria-busy={busy}
      data-selecting={selected.size > 0 || undefined}
      className="group/nodes flex flex-col gap-4"
    >
      {groups.map(({ label, items }) => (
        <div key={label}>
          <h2 className="mb-2 text-sm font-semibold text-muted">{label}</h2>
          <ul
            aria-label={label}
            className="grid grid-cols-2 items-start gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]"
          >
            {items.map((node) => (
              <NodeCard
                key={node.nodeId}
                node={node}
                checked={selected.has(node.nodeId)}
                target={targetOf(node)}
                where={
                  showSharing && node.owner !== null
                    ? `${node.owner.name} · ${t(`drive.sharing.${node.access}`)}`
                    : whereOf?.(node)
                }
                menuOpen={menuFor === node.nodeId}
                dropHere={dropOn === node.nodeId}
                draggable={draggable(node)}
                onCheck={handlers.onCheck}
                onStar={handlers.onStar}
                onMenu={handlers.onMenu}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const NodeCard = memo(function NodeCard({
  node,
  checked,
  target,
  where,
  menuOpen,
  dropHere,
  draggable,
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
}) {
  const file = node.kind === 'file';
  return (
    <li
      data-node={node.nodeId}
      data-drop-folder={file || node.access === 'viewer' ? undefined : node.nodeId}
      draggable={draggable}
      className={cx(
        'group relative flex min-w-0 flex-col rounded-md border',
        checked ? 'border-accent bg-tint' : 'border-border hover:bg-surface',
        dropHere && 'outline-2 -outline-offset-2 outline-accent',
      )}
    >
      <div
        className={cx(
          'relative flex items-start justify-between p-2',
          file ? 'aspect-[4/3] border-b border-border' : 'min-h-16',
        )}
      >
        <SelectBox node={node} checked={checked} quiet onCheck={onCheck} />
        <span className="pointer-events-none absolute inset-0 grid place-items-center">
          <TypeIcon node={node} size={file ? 56 : 36} />
        </span>
        {node.owner === null && (
          <StarButton node={node} onStar={onStar} className="relative -me-1 -mt-1" />
        )}
      </div>
      <div className="flex min-h-14 items-center gap-2 ps-3 pe-1">
        {file && <TypeIcon node={node} />}
        <span className="min-w-0 flex-1 py-1 text-sm">
          <NodeName node={node} target={target} className="line-clamp-2" />
          {where !== undefined && <span className="block text-muted">{where}</span>}
        </span>
        <MenuButton node={node} open={menuOpen} onMenu={onMenu} />
      </div>
      {/* Sur sa propre ligne : à côté du menu, il ne reste pas la place d'un mot. */}
      <ScanLine node={node} className="block px-2 pb-2 text-sm" />
    </li>
  );
});
