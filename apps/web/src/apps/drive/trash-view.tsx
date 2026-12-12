import { Alert, Button, Dialog, FileList, Spinner, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { formatDate } from '../../lib/format.ts';
import { KindIcon } from './icons.tsx';
import { flatten, useDriveTrash, useRefreshDrive } from './queries.ts';

const restoreButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-restore="${CSS.escape(id)}"]`);

/** Corbeille : restaurer un élément, vider après confirmation. */
export function TrashView({ user }: { user: AuthUser }) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const trash = useDriveTrash();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const pendingFocus = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const emptyButton = useRef<HTMLButtonElement>(null);
  const rows = flatten(trash.data?.pages);
  const title = t('drive.trashPage.title');

  // Après une restauration : focus sur la ligne voisine une fois la liste relue, sinon le titre.
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null || trash.isFetching) return;
    pendingFocus.current = null;
    (restoreButton(id) ?? heading.current)?.focus();
  }, [trash.isFetching, trash.data]);

  const restore = async (node: DriveNode) => {
    setError(null);
    const index = rows.findIndex((r) => r.nodeId === node.nodeId);
    const next = rows[index + 1]?.nodeId ?? rows[index - 1]?.nodeId ?? '';
    try {
      const restored = await api.restoreDriveNode(node.nodeId);
      announce(t('drive.announce.restored', { name: restored.name }));
      pendingFocus.current = next;
      await refresh();
    } catch (caught) {
      setError(caught);
    }
  };

  const empty = async () => {
    setError(null);
    try {
      await api.emptyDriveTrash();
      setConfirming(false);
      announce(t('drive.announce.emptied'));
      await refresh();
      heading.current?.focus();
    } catch (caught) {
      setConfirming(false);
      setError(caught);
    }
  };

  return (
    <ShellLayout user={user} title={t('drive.pageTitle', { name: title })}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
            {title}
          </h1>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="secondary">
              <Link to="/drive">{t('drive.trashPage.back')}</Link>
            </Button>
            {rows.length > 0 && (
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
        </div>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {trash.isPending ? (
          <Spinner label={t('app.loading')} />
        ) : trash.isError ? (
          <Alert tone="error">{problemMessage(t, trash.error)}</Alert>
        ) : rows.length === 0 ? (
          <p className="text-muted">{t('drive.trashPage.empty')}</p>
        ) : (
          <FileList
            caption={t('drive.trashPage.caption')}
            busy={trash.isFetching}
            columns={[
              { id: 'name', header: t('drive.columns.name') },
              {
                id: 'trashed',
                header: t('drive.columns.trashed'),
                className: 'hidden whitespace-nowrap sm:table-cell',
              },
              {
                id: 'actions',
                header: <VisuallyHidden>{t('drive.columns.actions')}</VisuallyHidden>,
              },
            ]}
            rows={rows.map((node) => ({
              id: node.nodeId,
              cells: [
                <Fragment key="name">
                  <span className="flex items-center gap-2">
                    <KindIcon kind={node.kind} />
                    <span>{node.name}</span>
                    <VisuallyHidden>
                      , {t(node.kind === 'folder' ? 'drive.kind.folder' : 'drive.kind.file')}
                    </VisuallyHidden>
                  </span>
                  {/* Colonne de date masquée sur petit écran : la date passe sous le nom. */}
                  {node.trashedAt !== null && (
                    <time
                      dateTime={node.trashedAt}
                      className="ms-6 block text-sm text-muted sm:hidden"
                    >
                      {t('drive.trashPage.trashedAt', {
                        date: formatDate(node.trashedAt, i18n.language),
                      })}
                    </time>
                  )}
                </Fragment>,
                node.trashedAt === null ? null : (
                  <time key="date" dateTime={node.trashedAt}>
                    {formatDate(node.trashedAt, i18n.language)}
                  </time>
                ),
                <Button
                  key="restore"
                  variant="secondary"
                  data-restore={node.nodeId}
                  // Le nom commence par le libellé visible (WCAG 2.5.3).
                  aria-label={t('drive.trashPage.restoreName', { name: node.name })}
                  onClick={() => void restore(node)}
                >
                  {t('drive.trashPage.restore')}
                </Button>,
              ],
            }))}
          />
        )}
        {trash.hasNextPage && (
          <div>
            <Button
              variant="secondary"
              disabled={trash.isFetchingNextPage}
              onClick={() => void trash.fetchNextPage()}
            >
              {t('drive.loadMore')}
            </Button>
          </div>
        )}
      </div>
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
            {t('drive.dialog.cancel')}
          </Button>
          <Button variant="danger" onClick={() => void empty()}>
            {t('drive.trashPage.confirm')}
          </Button>
        </div>
      </Dialog>
    </ShellLayout>
  );
}
