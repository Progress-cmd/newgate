import {
  Alert,
  Breadcrumb,
  Button,
  DropZone,
  FileList,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  QuotaMeter,
  Spinner,
  useAnnounce,
  VisuallyHidden,
} from '@newgate/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, DOCUMENT_KINDS, type DocumentKind, type DriveNode } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { readDroppedTree } from '../../lib/read-dropped-tree.ts';
import { useServices } from '../../lib/services.ts';
import type { UploadItem } from '../../lib/upload.ts';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { formatBytes, formatDate } from '../../lib/format.ts';
import { isEditable } from './editable.ts';
import { KindIcon } from './icons.tsx';
import { MoveDialog } from './move-dialog.tsx';
import { NameDialog } from './name-dialog.tsx';
import { InfectedDownloadDialog, ReleaseDialog } from './release-dialog.tsx';
import {
  flatten,
  useDriveChildren,
  useDriveNode,
  useDriveUsage,
  useRefreshDrive,
} from './queries.ts';
import {
  ScanMention,
  scanPresentation,
  useScanAnnouncements,
  useScanPolling,
} from './scan-status.tsx';
import { startDownload } from './start-download.ts';
import { UploadsPanel } from './uploads-panel.tsx';
import { VersionsDialog } from './versions-dialog.tsx';
import { ViewerDialog } from './viewer-dialog.tsx';

type DialogState =
  | { kind: 'create' }
  | { kind: 'document'; document: DocumentKind }
  | { kind: 'rename'; node: DriveNode }
  | { kind: 'move'; node: DriveNode }
  | { kind: 'versions'; node: DriveNode }
  | { kind: 'release'; node: DriveNode }
  | { kind: 'infected-download'; node: DriveNode }
  | { kind: 'viewer'; node: DriveNode; from: 'name' | 'menu' }
  | null;

const supportsFolders = () => 'webkitdirectory' in document.createElement('input');

const actionsButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-actions-for="${CSS.escape(id)}"]`);

const previewButton = (id: string) =>
  document.querySelector<HTMLElement>(`[data-preview-for="${CSS.escape(id)}"]`);

/** Dossier du drive : fil d'Ariane, actions, contenu, quota et téléversements. */
export function FolderView({ user, folderId }: { user: AuthUser; folderId: string }) {
  const { t, i18n } = useTranslation();
  const { api, uploads } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const folder = useDriveNode(folderId);
  const children = useDriveChildren(folderId);
  const usage = useDriveUsage();
  const navigate = useNavigate();
  // Sans éditeur dans l'instance, rien de lui n'apparaît (D-85).
  const editor = usage.data?.officeEnabled === true;
  // Sans aperçu dans l'instance, aucune visionneuse (D-94).
  const previewable = usage.data?.previewEnabled === true;
  const online = useOnline();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  // Ligne qui reprend le focus une fois la liste relue (après un retrait ou un renommage).
  const pendingFocus = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const newDocumentButton = useRef<HTMLButtonElement>(null);
  const newFolderButton = useRef<HTMLButtonElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [folderUpload] = useState(supportsFolders);

  const rows = flatten(children.data?.pages);
  // Interrogation tant qu'une ligne attend son verdict, et annonce des verdicts arrivés (D-90).
  useScanPolling(
    rows.some((n) => n.scan?.status === 'pending'),
    () => void children.refetch(),
  );
  const scanned = useMemo(
    () => flatten(children.data?.pages).map((n) => ({ key: n.nodeId, name: n.name, scan: n.scan })),
    [children.data],
  );
  useScanAnnouncements(scanned);
  const name = (n: { name: string }) => (n.name === '' ? t('drive.root') : n.name);
  const title = folder.data === undefined ? t('drive.title') : name(folder.data);

  // Changement de dossier : le focus va au titre (s'il n'est nulle part ailleurs).
  useEffect(() => {
    if (folder.data === undefined) return;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [folderId, folder.data]);

  // Après une modification qui retire ou renomme une ligne : focus sur la ligne voulue, sinon le titre.
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null || children.isFetching) return;
    pendingFocus.current = null;
    (actionsButton(id) ?? heading.current)?.focus();
  }, [children.isFetching, children.data]);

  // Le champ « dossier » n'est pas un attribut connu de React.
  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
  }, [folderUpload]);

  const neighbour = (node: DriveNode) => {
    const index = rows.findIndex((r) => r.nodeId === node.nodeId);
    return rows[index + 1]?.nodeId ?? rows[index - 1]?.nodeId ?? '';
  };

  const upload = async (items: readonly UploadItem[], folders: readonly string[] = []) => {
    if (items.length === 0 && folders.length === 0) return;
    setActionError(null);
    announce(t('drive.announce.uploadStart', { count: items.length }));
    const before = uploads.entries().length;
    try {
      await uploads.add(folderId, items, folders);
    } catch (caught) {
      setActionError(caught);
    }
    const mine = uploads.entries().slice(before);
    const count = (status: string) => mine.filter((e) => e.status === status).length;
    const parts = [t('drive.announce.uploadDone', { count: count('done') })];
    if (count('error') > 0) parts.push(t('drive.announce.uploadFailed', { count: count('error') }));
    if (count('skipped') > 0) parts.push(t('drive.announce.skipped', { count: count('skipped') }));
    announce(parts.join(' '));
    await refresh();
  };

  const fromInput = (input: HTMLInputElement, withFolders: boolean) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    const items = files.map((file) => {
      const relative = withFolders ? file.webkitRelativePath.normalize('NFC') : '';
      const dir = relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
      return { file, dir, name: file.name.normalize('NFC') };
    });
    const folders = new Set<string>();
    for (const { dir } of items) {
      const parts = dir === '' ? [] : dir.split('/');
      for (let i = 1; i <= parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    }
    void upload(items, [...folders]);
  };

  const run = async (action: () => Promise<void>) => {
    setActionError(null);
    try {
      await action();
    } catch (caught) {
      setActionError(caught);
      // Un refus d'état (409) : la ligne a pu changer entre l'affichage et le clic, la relire.
      if (caught instanceof ApiError && caught.status === 409) await refresh();
    }
  };

  const download = (node: DriveNode) =>
    run(async () => {
      const { url } = await api.issueDriveDownload(node.nodeId);
      startDownload(url);
      actionsButton(node.nodeId)?.focus();
    });

  const trash = (node: DriveNode) =>
    run(async () => {
      const next = neighbour(node);
      await api.trashDriveNode(node.nodeId);
      announce(t('drive.announce.trashed', { name: node.name }));
      pendingFocus.current = next;
      await refresh();
    });

  // Une relecture qui échoue laisse la page en place (visionneuse et dialogues compris) : seuls un dossier
  // jamais lu ou un dossier disparu la remplacent.
  const missing = folder.error instanceof ApiError && folder.error.status === 404;
  if (folder.isError && (folder.data === undefined || missing)) {
    return (
      <ShellLayout user={user} title={t('drive.title')}>
        <div className="flex flex-col gap-4">
          <h1 className="text-xl font-semibold">{t('drive.title')}</h1>
          <Alert tone="error">
            {missing ? t('drive.folderNotFound') : problemMessage(t, folder.error)}
          </Alert>
          <div>
            <Button asChild variant="secondary">
              <Link to="/drive">{t('drive.trashPage.back')}</Link>
            </Button>
          </div>
        </div>
      </ShellLayout>
    );
  }

  const crumbs = folder.data
    ? [
        ...folder.data.path.map((p, i) => ({
          id: p.nodeId,
          label: name(p),
          href: i === 0 ? '/drive' : `/drive/${p.nodeId}`,
        })),
        { id: folder.data.nodeId, label: name(folder.data) },
      ]
    : [];

  const busyCaption = t('drive.caption', { name: title });

  return (
    <ShellLayout user={user} title={t('drive.pageTitle', { name: title })}>
      <DropZone
        hint={t('drive.dropHint')}
        activeLabel={t('drive.dropActive', { name: title })}
        disabled={!online}
        onDrop={(data) => {
          // Les entrées se lisent pendant l'événement : readDroppedTree les prend tout de suite.
          const tree = readDroppedTree(data.items);
          void tree.then(
            (found) =>
              upload(
                found.files.map((f) => ({ file: f.file, dir: f.dir, name: f.name })),
                found.folders,
              ),
            (caught: unknown) => {
              setActionError(caught);
            },
          );
        }}
      >
        <div className="flex flex-col gap-6">
          {crumbs.length > 1 && (
            <Breadcrumb
              label={t('drive.breadcrumb')}
              items={crumbs}
              expandLabel={t('drive.expandPath')}
              renderLink={(item, className) => (
                <Link to={item.href} className={className}>
                  {item.label}
                </Link>
              )}
            />
          )}
          <div className="flex flex-wrap items-start justify-between gap-4">
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-xl font-semibold outline-none [overflow-wrap:anywhere]"
            >
              {title}
            </h1>
            {usage.data !== undefined && (
              <QuotaMeter
                className="w-full sm:w-64"
                label={t('drive.quota.label')}
                used={usage.data.usedBytes}
                limit={usage.data.limitBytes}
                valueText={t('drive.quota.value', {
                  used: formatBytes(usage.data.usedBytes, i18n.language),
                  limit: formatBytes(usage.data.limitBytes, i18n.language),
                })}
                nearlyFullText={t('drive.quota.nearlyFull')}
              />
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            {editor && (
              <Menu>
                <MenuTrigger
                  ref={newDocumentButton}
                  variant="primary"
                  disabled={folder.data === undefined}
                >
                  {t('drive.office.new')}
                  <span aria-hidden="true">▾</span>
                </MenuTrigger>
                <MenuContent
                  align="start"
                  onCloseAutoFocus={(e) => {
                    // Le dialogue vient de prendre le focus : ne pas le lui reprendre.
                    if (document.querySelector('dialog[open]') !== null) e.preventDefault();
                  }}
                >
                  {DOCUMENT_KINDS.map((document) => (
                    <MenuItem
                      key={document}
                      onSelect={() => {
                        setDialog({ kind: 'document', document });
                      }}
                    >
                      {t(`drive.office.${document}`)}
                    </MenuItem>
                  ))}
                </MenuContent>
              </Menu>
            )}
            <Button
              ref={newFolderButton}
              variant={editor ? 'secondary' : 'primary'}
              disabled={folder.data === undefined}
              onClick={() => {
                setDialog({ kind: 'create' });
              }}
            >
              {t('drive.newFolder')}
            </Button>
            <Button
              variant="secondary"
              disabled={!online || folder.data === undefined}
              onClick={() => filesInput.current?.click()}
            >
              {t('drive.uploadFiles')}
            </Button>
            {folderUpload && (
              <Button
                variant="secondary"
                disabled={!online || folder.data === undefined}
                onClick={() => folderInput.current?.click()}
              >
                {t('drive.uploadFolder')}
              </Button>
            )}
            <Button asChild variant="ghost">
              <Link to="/drive/trash">{t('drive.trashLink')}</Link>
            </Button>
            <input
              ref={filesInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                fromInput(e.currentTarget, false);
              }}
            />
            {folderUpload && (
              <input
                ref={folderInput}
                type="file"
                multiple
                hidden
                data-folder=""
                onChange={(e) => {
                  fromInput(e.currentTarget, true);
                }}
              />
            )}
          </div>
          {!online && <Alert tone="info">{t('drive.offline')}</Alert>}
          {actionError !== null && <Alert tone="error">{problemMessage(t, actionError)}</Alert>}

          {children.isPending ? (
            <Spinner label={t('app.loading')} />
          ) : children.isError ? (
            <Alert tone="error">{problemMessage(t, children.error)}</Alert>
          ) : rows.length === 0 ? (
            <p className="text-muted">{t('drive.empty')}</p>
          ) : (
            <FileList
              caption={busyCaption}
              busy={children.isFetching}
              columns={[
                { id: 'name', header: t('drive.columns.name') },
                { id: 'size', header: t('drive.columns.size'), className: 'whitespace-nowrap' },
                {
                  id: 'modified',
                  header: t('drive.columns.modified'),
                  className: 'hidden whitespace-nowrap sm:table-cell',
                },
                {
                  id: 'actions',
                  header: <VisuallyHidden>{t('drive.columns.actions')}</VisuallyHidden>,
                },
              ]}
              rows={rows.map((node) => {
                const scanned = scanPresentation(node.scan);
                return {
                  id: node.nodeId,
                  cells: [
                    <Fragment key="name">
                      <span className="flex items-center gap-2">
                        <KindIcon kind={node.kind} />
                        {node.kind === 'folder' ? (
                          <Link
                            to="/drive/$folderId"
                            params={{ folderId: node.nodeId }}
                            className="text-accent underline-offset-4 hover:underline"
                          >
                            {node.name}
                          </Link>
                        ) : editor && isEditable(node) && scanned.editor ? (
                          <Link
                            to="/drive/edit/$fileId"
                            params={{ fileId: node.nodeId }}
                            className="text-accent underline-offset-4 hover:underline"
                          >
                            {node.name}
                          </Link>
                        ) : previewable ? (
                          // Tout fichier : la visionneuse dit pourquoi quand elle ne peut pas l'afficher.
                          <button
                            type="button"
                            aria-haspopup="dialog"
                            data-preview-for={node.nodeId}
                            className="min-h-6 text-start text-accent underline-offset-4 [overflow-wrap:anywhere] hover:underline"
                            onClick={() => {
                              setDialog({ kind: 'viewer', node, from: 'name' });
                            }}
                          >
                            {node.name}
                          </button>
                        ) : (
                          <span>{node.name}</span>
                        )}
                        <VisuallyHidden>
                          , {t(node.kind === 'folder' ? 'drive.kind.folder' : 'drive.kind.file')}
                        </VisuallyHidden>
                      </span>
                      {node.scan !== null && scanned.mention !== null && (
                        <div className="ms-6 mt-1">
                          <ScanMention scan={node.scan} />
                        </div>
                      )}
                      {/* Colonne de date masquée sur petit écran : la date passe sous le nom. */}
                      <time
                        dateTime={node.updatedAt}
                        className="ms-6 block text-sm text-muted sm:hidden"
                      >
                        {t('drive.modifiedAt', { date: formatDate(node.updatedAt, i18n.language) })}
                      </time>
                    </Fragment>,
                    node.kind === 'file' ? (
                      formatBytes(node.sizeBytes, i18n.language)
                    ) : (
                      <span key="size">
                        <span aria-hidden="true">—</span>
                        <VisuallyHidden>{t('drive.noSize')}</VisuallyHidden>
                      </span>
                    ),
                    <time key="date" dateTime={node.updatedAt}>
                      {formatDate(node.updatedAt, i18n.language)}
                    </time>,
                    <Menu key="actions">
                      <MenuTrigger
                        data-actions-for={node.nodeId}
                        className="min-h-8 min-w-8 justify-center"
                      >
                        <span aria-hidden="true">⋯</span>
                        <VisuallyHidden>
                          {t('drive.actionsFor', { name: node.name })}
                        </VisuallyHidden>
                      </MenuTrigger>
                      <MenuContent
                        onCloseAutoFocus={(e) => {
                          e.preventDefault();
                        }}
                      >
                        {node.kind === 'file' && (
                          <>
                            {previewable && node.preview !== null && (
                              <MenuItem
                                onSelect={() => {
                                  setDialog({ kind: 'viewer', node, from: 'menu' });
                                }}
                              >
                                {t('drive.viewer.open')}
                              </MenuItem>
                            )}
                            <MenuItem
                              {...(scanned.download.ok
                                ? {
                                    onSelect: () => {
                                      if (scanned.confirmDownload) {
                                        setDialog({ kind: 'infected-download', node });
                                      } else void download(node);
                                    },
                                  }
                                : {
                                    unavailableReason: t(
                                      `drive.scan.reason.${scanned.download.reason}`,
                                    ),
                                  })}
                            >
                              {t('drive.download')}
                            </MenuItem>
                            {scanned.canRelease && (
                              <MenuItem
                                onSelect={() => {
                                  setDialog({ kind: 'release', node });
                                }}
                              >
                                {t('drive.scan.release')}
                              </MenuItem>
                            )}
                            <MenuItem
                              onSelect={() => {
                                setDialog({ kind: 'versions', node });
                              }}
                            >
                              {t('drive.versions.open')}
                            </MenuItem>
                          </>
                        )}
                        <MenuItem
                          onSelect={() => {
                            setDialog({ kind: 'rename', node });
                          }}
                        >
                          {t('drive.rename')}
                        </MenuItem>
                        <MenuItem
                          onSelect={() => {
                            setDialog({ kind: 'move', node });
                          }}
                        >
                          {t('drive.move')}
                        </MenuItem>
                        <MenuItem onSelect={() => void trash(node)}>{t('drive.trash')}</MenuItem>
                      </MenuContent>
                    </Menu>,
                  ],
                };
              })}
            />
          )}
          {children.hasNextPage && (
            <div>
              <Button
                variant="secondary"
                disabled={children.isFetchingNextPage}
                onClick={() => void children.fetchNextPage()}
              >
                {t('drive.loadMore')}
              </Button>
            </div>
          )}
          <UploadsPanel />
        </div>
      </DropZone>

      <NameDialog
        open={dialog?.kind === 'create'}
        title={t('drive.dialog.newFolderTitle')}
        submitLabel={t('drive.dialog.create')}
        returnFocusTo={() => newFolderButton.current}
        onClose={() => {
          setDialog(null);
        }}
        onSubmit={async (value) => {
          const created = await api.createDriveFolder(folderId, value);
          setDialog(null);
          announce(t('drive.announce.created', { name: created.name }));
          await refresh();
        }}
      />
      {dialog?.kind === 'document' && (
        <NameDialog
          open
          title={t(`drive.office.newTitle.${dialog.document}`)}
          submitLabel={t('drive.dialog.create')}
          initial={t('drive.office.untitled')}
          select="all"
          returnFocusTo={() => newDocumentButton.current}
          onClose={() => {
            setDialog(null);
          }}
          onSubmit={async (value) => {
            const created = await api.createDriveDocument(folderId, dialog.document, value);
            announce(t('drive.announce.documentCreated', { name: created.name }));
            await navigate({ to: '/drive/edit/$fileId', params: { fileId: created.nodeId } });
          }}
        />
      )}
      {dialog?.kind === 'rename' && (
        <NameDialog
          open
          title={t('drive.dialog.renameTitle', { name: dialog.node.name })}
          submitLabel={t('drive.dialog.save')}
          initial={dialog.node.name}
          select={dialog.node.kind === 'file' ? 'stem' : 'all'}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
          onSubmit={async (value) => {
            const renamed = await api.updateDriveNode(dialog.node.nodeId, { name: value });
            setDialog(null);
            announce(t('drive.announce.renamed', { from: dialog.node.name, to: renamed.name }));
            pendingFocus.current = renamed.nodeId;
            await refresh();
          }}
        />
      )}
      {dialog?.kind === 'viewer' && (
        <ViewerDialog
          node={dialog.node}
          rows={rows}
          hasNextPage={children.hasNextPage}
          loadMore={async () => {
            const next = await children.fetchNextPage();
            return {
              rows: flatten(next.data?.pages),
              hasNextPage: next.hasNextPage,
              error: next.isError ? next.error : null,
            };
          }}
          returnFocusTo={() =>
            (dialog.from === 'name' ? previewButton : actionsButton)(dialog.node.nodeId) ??
            heading.current
          }
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'versions' && (
        <VersionsDialog
          node={dialog.node}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'release' && (
        <ReleaseDialog
          nodeId={dialog.node.nodeId}
          name={dialog.node.name}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      {dialog?.kind === 'infected-download' && (
        <InfectedDownloadDialog
          name={dialog.node.name}
          signature={dialog.node.scan?.signature ?? null}
          returnFocusTo={() => actionsButton(dialog.node.nodeId)}
          onConfirm={() => void download(dialog.node)}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
      <MoveDialog
        node={dialog?.kind === 'move' ? dialog.node : null}
        returnFocusTo={() => heading.current}
        onClose={() => {
          setDialog(null);
        }}
        onMoved={(node, target) => {
          const next = neighbour(node);
          setDialog(null);
          announce(t('drive.announce.moved', { name: node.name, to: target }));
          pendingFocus.current = next;
          void refresh();
        }}
      />
    </ShellLayout>
  );
}
