import { Alert, Button, Dialog, Spinner, useAnnounce } from '@newgate/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useStable } from '../../lib/use-stable.ts';
import { useDrivePage } from './drive-context.ts';
import { NodeList } from './node-list.tsx';
import { useDriveTrash, useListing, useRefreshDrive } from './queries.ts';
import { runBatch } from '../../lib/run-batch.ts';
import { SelectionBar } from '../../shell/selection-bar.tsx';
import { useListKeys } from '../../lib/use-list-keys.ts';
import { useSelection } from '../../lib/use-selection.ts';

const restoreButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-restore="${CSS.escape(id)}"]`);
const ignore = () => undefined;
const never = () => false;
const opensNothing = () => null;

/** Corbeille : restaurer un ou plusieurs éléments, vider après confirmation. */
export function TrashView() {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const page = useDrivePage();
  const listing = useListing(useDriveTrash());
  const { nodes, isFetching } = listing;
  const [confirming, setConfirming] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const emptyButton = useRef<HTMLButtonElement>(null);
  const ids = useMemo(() => nodes.map((n) => n.nodeId), [nodes]);
  const selection = useSelection(ids);
  const count = selection.selected.size;
  const title = t('drive.trashPage.title');

  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, []);

  // Après une restauration : focus sur la ligne voisine une fois la liste relue, sinon le titre.
  const { takeFocus } = page;
  useEffect(() => {
    if (isFetching) return;
    const id = takeFocus();
    if (id !== null) (restoreButton(id) ?? heading.current)?.focus();
  }, [isFetching, nodes, takeFocus]);

  useEffect(() => {
    if (count > 0) announce(t('common.selection.count', { count }));
  }, [count, announce, t]);

  const restore = async (targets: readonly DriveNode[]) => {
    page.report(null);
    const leaving = new Set(targets.map((n) => n.nodeId));
    const last = nodes.findLastIndex((n) => leaving.has(n.nodeId));
    const next = nodes[last + 1] ?? nodes.slice(0, last).findLast((n) => !leaving.has(n.nodeId));
    let name = '';
    let elsewhere = 0;
    // Le dernier jeté d'abord, un par un : un dossier revient avant ce qu'il contenait déjà jeté.
    const latest = targets.toSorted((a, b) => (b.trashedAt ?? '').localeCompare(a.trashedAt ?? ''));
    const { done, failed } = await runBatch(
      latest,
      async (n) => {
        const now = await api.restoreDriveNode(n.nodeId);
        name = now.name;
        if (now.parentId !== n.parentId) elsewhere += 1;
      },
      1,
    );
    if (done.length > 0) {
      page.focusLater(next?.nodeId ?? '');
      page.notify(
        [
          done.length === 1
            ? t('drive.announce.restored', { name })
            : t('drive.batch.restored', { count: done.length }),
          ...(elsewhere > 0 ? [t('drive.undo.moved', { count: elsewhere })] : []),
        ].join(' '),
      );
    }
    page.reportFailures(failed);
    await refresh();
  };

  const run = (targets: readonly DriveNode[]) => {
    if (!page.busy) void page.exclusive(() => restore(targets));
  };

  const empty = async () => {
    page.report(null);
    try {
      await api.emptyDriveTrash();
      setConfirming(false);
      announce(t('drive.announce.emptied'));
      await refresh();
      heading.current?.focus();
    } catch (caught) {
      setConfirming(false);
      page.report(caught);
    }
  };

  useListKeys({
    ...(nodes.length > 0 ? { onSelectAll: selection.all } : {}),
    ...(count > 0 ? { onClear: selection.clear } : {}),
  });
  const onCheck = useStable((id: string, extend: boolean) => {
    if (extend) selection.range(id);
    else selection.toggle(id);
  });
  const restoreOne = useStable((node: DriveNode) => {
    run([node]);
  });
  const trashAction = useStable((node: DriveNode) => (
    <Button
      variant="secondary"
      data-restore={node.nodeId}
      // Le nom commence par le libellé visible (WCAG 2.5.3).
      aria-label={t('drive.trashPage.restoreName', { name: node.name })}
      onClick={() => {
        restoreOne(node);
      }}
    >
      {t('drive.trashPage.restore')}
    </Button>
  ));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
          {title}
        </h1>
        {nodes.length > 0 && (
          <Button
            ref={emptyButton}
            variant="danger"
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t('drive.trashPage.emptyTrash')}
          </Button>
        )}
      </div>
      {count > 0 && (
        <SelectionBar
          count={count}
          actions={[{ id: 'restore', label: t('drive.trashPage.restore'), icon: 'back' }]}
          busy={page.busy}
          onAction={() => {
            run(nodes.filter((n) => selection.selected.has(n.nodeId)));
          }}
          onClear={() => {
            selection.clear();
            heading.current?.focus();
          }}
        />
      )}
      {listing.error !== null && <Alert tone="error">{problemMessage(t, listing.error)}</Alert>}
      {listing.isPending ? (
        <Spinner label={t('app.loading')} />
      ) : nodes.length === 0 && listing.error !== null ? null : nodes.length === 0 ? (
        <p className="text-muted">{t('drive.trashPage.empty')}</p>
      ) : (
        <NodeList
          caption={t('drive.trashPage.caption')}
          busy={isFetching}
          nodes={nodes}
          selected={selection.selected}
          targetOf={opensNothing}
          menuFor={null}
          dropOn={null}
          draggable={never}
          onCheck={onCheck}
          onStar={ignore}
          onMenu={ignore}
          onCheckAll={() => {
            if (count === nodes.length) selection.clear();
            else selection.all();
          }}
          trashAction={trashAction}
        />
      )}
      {listing.hasNextPage && (
        <div>
          <Button
            variant="secondary"
            disabled={listing.isFetchingNextPage}
            onClick={() => void listing.loadMore()}
          >
            {t('drive.loadMore')}
          </Button>
        </div>
      )}
      <Dialog
        open={confirming}
        title={t('drive.trashPage.confirmTitle')}
        description={t('drive.trashPage.confirmText')}
        returnFocusTo={() => emptyButton.current ?? heading.current}
        onClose={() => {
          setConfirming(false);
        }}
      >
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            data-autofocus=""
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t('common.dialog.cancel')}
          </Button>
          <Button variant="danger" onClick={() => void page.exclusive(empty)}>
            {t('drive.trashPage.confirm')}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
