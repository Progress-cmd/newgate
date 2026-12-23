// Page de l'appli Fichiers : le cadre, la recherche, « Nouveau », l'envoi de fichiers et le dernier message.
// Elle reste en place d'une vue à l'autre ; chaque vue (dossier, récents, favoris, recherche, corbeille) vient
// dedans.
import {
  Alert,
  DropZone,
  Icon,
  type IconName,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  Spinner,
  Toast,
  useAnnounce,
} from '@newgate/ui';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DOCUMENT_KINDS, type DocumentKind, type DriveNode } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { readDroppedTree } from '../../lib/read-dropped-tree.ts';
import { useServices } from '../../lib/services.ts';
import type { UploadItem } from '../../lib/upload.ts';
import { useStable } from '../../lib/use-stable.ts';
import { SearchField } from '../../shell/search-field.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { DrivePageContext, type DrivePageTools } from './drive-context.ts';
import { DriveSections } from './drive-sidebar.tsx';
import { FavoritesView, MAX_SEARCH_LENGTH, RecentView, SearchView } from './flat-views.tsx';
import { FolderView } from './folder-view.tsx';
import { NameDialog } from './name-dialog.tsx';
import { placeOf, searchStateOf } from './place.ts';
import { useDriveNode, useDriveRoot, useDriveUsage, useRefreshDrive } from './queries.ts';
import type { BatchResult } from './run-batch.ts';
import { TrashView } from './trash-view.tsx';
import { UploadsPanel } from './uploads-panel.tsx';
import { useListKeys } from './use-list-keys.ts';
import { dropFolderOf } from './use-node-drag.ts';

/** Attente après la frappe avant de chercher. */
const SEARCH_DELAY_MS = 250;
/** Noms cités dans un message d'échec. */
const NAMED = 3;

const DOCUMENT_ICONS: Record<DocumentKind, IconName> = {
  document: 'document',
  spreadsheet: 'spreadsheet',
  presentation: 'presentation',
};

const supportsFolders = () => 'webkitdirectory' in document.createElement('input');

interface Message {
  key: number;
  text: string;
  undo: (() => Promise<void>) | undefined;
}

export function DrivePage({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api, uploads } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const navigate = useNavigate();
  const online = useOnline();
  const usage = useDriveUsage();
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const location: unknown = useLocation();
  const { pathname, state } = location as { pathname: string; state: unknown };
  const place = placeOf(pathname);
  const root = useDriveRoot();
  const folderId = place.kind === 'folder' ? place.folderId : root.data?.nodeId;
  const inFolder = place.kind === 'root' || place.kind === 'folder';
  const folder = useDriveNode(inFolder ? folderId : undefined);
  // Où vont les nouveautés : le dossier affiché, sinon « Mes fichiers ».
  const target = inFolder ? folder.data?.nodeId : root.data?.nodeId;
  const nameOf = (n: { name: string } | undefined) =>
    n === undefined ? t('drive.title') : n.name === '' ? t('drive.root') : n.name;
  const targetName = inFolder ? nameOf(folder.data) : t('drive.root');

  const [error, setError] = useState<unknown>(null);
  const [failures, setFailures] = useState<BatchResult<DriveNode>['failed']>([]);
  const [message, setMessage] = useState<Message | null>(null);
  const [lastUndo, setLastUndo] = useState<(() => Promise<void>) | null>(null);
  // Actions sur les fichiers, l'une après l'autre.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [running, setRunning] = useState(0);
  const busy = running > 0;
  const [creating, setCreating] = useState<'folder' | DocumentKind | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [folderUpload] = useState(supportsFolders);
  const focusTarget = useRef<string | null>(null);

  // Le champ « dossier » n'est pas un attribut connu de React.
  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
  }, [folderUpload]);

  // Un autre endroit : ses erreurs ne sont plus celles qu'on voit.
  const [shownAt, setShownAt] = useState(pathname);
  if (shownAt !== pathname) {
    setShownAt(pathname);
    setError(null);
    setFailures([]);
  }

  const notify = useStable((text: string, undo?: () => Promise<void>) => {
    announce(undo === undefined ? text : `${text} ${t('drive.undo.hint')}`);
    setMessage((before) => ({ key: (before?.key ?? 0) + 1, text, undo }));
    setLastUndo(() => undo ?? null);
  });
  const exclusive = useStable(<T,>(task: () => Promise<T>): Promise<T> => {
    // Ce qu'on pourrait défaire n'est plus la dernière action.
    setLastUndo(null);
    setMessage(null);
    setRunning((n) => n + 1);
    const result = queue.current.then(task);
    queue.current = result
      .catch(() => undefined)
      .then(() => {
        setRunning((n) => n - 1);
      });
    return result;
  });
  const runUndo = () => {
    if (lastUndo === null || busy) return;
    setLastUndo(null);
    setMessage(null);
    void exclusive(lastUndo).catch(setError);
  };
  useListKeys(lastUndo === null ? {} : { onUndo: runUndo });

  const uploadTo = async (
    into: string,
    items: readonly UploadItem[],
    folders: readonly string[] = [],
  ) => {
    if (items.length === 0 && folders.length === 0) return;
    setError(null);
    // Depuis une autre vue, on va voir arriver les fichiers.
    if (!inFolder && into === root.data?.nodeId) void navigate({ to: '/drive' });
    announce(t('drive.announce.uploadStart', { count: items.length }));
    const before = uploads.entries().length;
    try {
      await uploads.add(into, items, folders);
    } catch (caught) {
      setError(caught);
    }
    const mine = uploads.entries().slice(before);
    const count = (status: string) => mine.filter((e) => e.status === status).length;
    const parts = [t('drive.announce.uploadDone', { count: count('done') })];
    if (count('error') > 0) parts.push(t('drive.announce.uploadFailed', { count: count('error') }));
    if (count('skipped') > 0) parts.push(t('drive.announce.skipped', { count: count('skipped') }));
    announce(parts.join(' '));
    await refresh();
  };

  const uploadDropped = useStable((into: string, data: DataTransfer) => {
    // Les entrées se lisent pendant l'événement : readDroppedTree les prend tout de suite.
    readDroppedTree(data.items).then(
      (found) =>
        uploadTo(
          into,
          found.files.map((f) => ({ file: f.file, dir: f.dir, name: f.name })),
          found.folders,
        ),
      setError,
    );
  });

  const fromInput = (input: HTMLInputElement, withFolders: boolean) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (target === undefined) return;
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
    void uploadTo(target, items, [...folders]);
  };

  // Sans éditeur dans l'instance, rien de lui n'apparaît (D-85) ; sans aperçu, aucune visionneuse (D-94).
  const editor = usage.data?.officeEnabled === true;
  const previewable = usage.data?.previewEnabled === true;
  const tools = useMemo<DrivePageTools>(
    () => ({
      can: { editor, previewable },
      notify,
      exclusive,
      busy,
      report: (caught) => {
        setError(caught);
        if (caught === null) setFailures([]);
      },
      reportFailures: setFailures,
      uploadDropped,
      focusLater: (nodeId) => {
        focusTarget.current = nodeId;
      },
      takeFocus: () => {
        const id = focusTarget.current;
        focusTarget.current = null;
        return id;
      },
    }),
    [editor, previewable, notify, exclusive, busy, uploadDropped],
  );

  const title = inFolder
    ? nameOf(folder.data)
    : t(place.kind === 'trash' ? 'drive.trashPage.title' : `drive.${place.kind}`, {
        // La recherche dit son texte dans la page, pas dans le titre de l'onglet.
        defaultValue: t('drive.search.empty'),
      });
  const [refused] = failures;
  const names = failures.slice(0, NAMED).map((f) => f.item.name);

  return (
    <ShellLayout
      user={user}
      title={t('drive.pageTitle', {
        name: place.kind === 'search' ? t('drive.search.empty') : title,
      })}
      search={<DriveSearch key="search" pathname={pathname} state={state} />}
      sidebar={{
        label: t('nav.menu'),
        action: (
          <Menu>
            <MenuTrigger
              ref={newButton}
              variant="primary"
              className="min-h-11"
              disabled={target === undefined}
            >
              <Icon name="plus" />
              {t('drive.new')}
            </MenuTrigger>
            <MenuContent
              align="start"
              onCloseAutoFocus={(e) => {
                // Le dialogue vient de prendre le focus : ne pas le lui reprendre.
                if (document.querySelector('dialog[open]') !== null) e.preventDefault();
              }}
            >
              <MenuItem
                onSelect={() => {
                  setCreating('folder');
                }}
              >
                <Icon name="folder" size={18} />
                {t('drive.newFolderEntry')}
              </MenuItem>
              {editor &&
                DOCUMENT_KINDS.map((kind) => (
                  <MenuItem
                    key={kind}
                    onSelect={() => {
                      setCreating(kind);
                    }}
                  >
                    <Icon name={DOCUMENT_ICONS[kind]} size={18} />
                    {t(`drive.office.${kind}`)}
                  </MenuItem>
                ))}
              <MenuSeparator />
              {(folderUpload ? ([false, true] as const) : ([false] as const)).map((whole) => (
                <MenuItem
                  key={String(whole)}
                  {...(online
                    ? {
                        onSelect: () => {
                          (whole ? folderInput : filesInput).current?.click();
                        },
                      }
                    : { unavailableReason: t('drive.offline') })}
                >
                  <Icon name="upload" size={18} />
                  {t(whole ? 'drive.uploadFolder' : 'drive.uploadFiles')}
                </MenuItem>
              ))}
            </MenuContent>
          </Menu>
        ),
        content: <DriveSections current={place.kind} />,
      }}
    >
      <DrivePageContext value={tools}>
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
        <Dropping
          name={targetName}
          disabled={!online || place.kind === 'trash' || target === undefined}
          hinted={inFolder}
          onDrop={(data, element) => {
            const into = dropFolderOf(element) ?? target;
            if (into !== undefined) uploadDropped(into, data);
          }}
        >
          <div className="flex flex-col gap-4">
            {!online && <Alert tone="info">{t('drive.offline')}</Alert>}
            {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
            {refused !== undefined && (
              <Alert tone="error">
                {t('drive.batch.failed', {
                  count: failures.length,
                  names:
                    failures.length > NAMED
                      ? t('drive.batch.more', {
                          names: names.join(', '),
                          count: failures.length - NAMED,
                        })
                      : names.join(', '),
                  reason: problemMessage(t, refused.error),
                })}
              </Alert>
            )}
            {place.kind === 'trash' ? (
              <TrashView />
            ) : place.kind === 'recent' ? (
              <RecentView />
            ) : place.kind === 'favorites' ? (
              <FavoritesView />
            ) : place.kind === 'search' ? (
              <SearchView q={searchStateOf(state).q} />
            ) : folderId !== undefined ? (
              <FolderView key={folderId} folderId={folderId} />
            ) : root.isError ? (
              <Alert tone="error">{problemMessage(t, root.error)}</Alert>
            ) : (
              <Spinner label={t('app.loading')} />
            )}
            <UploadsPanel />
          </div>
        </Dropping>
        {message !== null && (
          <div className="fixed bottom-4 left-1/2 z-40 w-max -translate-x-1/2 max-lg:not-low:bottom-20 max-sm:not-low:bottom-36">
            <Toast
              key={message.key}
              message={message.text}
              {...(message.undo === undefined
                ? {}
                : { action: { label: t('drive.undo.action'), onAction: runUndo } })}
              closeLabel={t('drive.undo.close')}
              onClose={() => {
                const focused = document.activeElement?.closest('[data-toast]') != null;
                setMessage(null);
                setLastUndo(null);
                if (focused) document.querySelector<HTMLElement>('h1')?.focus();
              }}
            />
          </div>
        )}
      </DrivePageContext>

      {creating !== null && target !== undefined && (
        <NameDialog
          open
          title={
            creating === 'folder'
              ? t('drive.dialog.newFolderTitle')
              : t(`drive.office.newTitle.${creating}`)
          }
          submitLabel={t('drive.dialog.create')}
          {...(creating === 'folder'
            ? {}
            : { initial: t('drive.office.untitled'), select: 'all' as const })}
          returnFocusTo={() => newButton.current}
          onClose={() => {
            setCreating(null);
          }}
          onSubmit={async (value) => {
            if (creating === 'folder') {
              const created = await api.createDriveFolder(target, value);
              setCreating(null);
              announce(t('drive.announce.created', { name: created.name }));
              if (!inFolder) await navigate({ to: '/drive' });
              await refresh();
              return;
            }
            const created = await api.createDriveDocument(target, creating, value);
            announce(t('drive.announce.documentCreated', { name: created.name }));
            await navigate({ to: '/drive/edit/$fileId', params: { fileId: created.nodeId } });
          }}
        />
      )}
    </ShellLayout>
  );
}

/** Zone de dépôt de toute la vue ; le texte nomme le dossier visé, celui de la liste ou celui affiché. */
function Dropping({
  name,
  disabled,
  hinted,
  onDrop,
  children,
}: {
  name: string;
  disabled: boolean;
  hinted: boolean;
  onDrop: (data: DataTransfer, target: Element) => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [over, setOver] = useState<string | null>(null);
  return (
    // N'écoute que pour nommer le dossier survolé.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        const row = (event.target as Element).closest('[data-drop-folder]');
        setOver(row === null ? null : (row.querySelector('[data-name]') ?? row).textContent);
      }}
    >
      <DropZone
        {...(hinted ? { hint: t('drive.dropHint') } : {})}
        activeLabel={t('drive.dropActive', { name: over ?? name })}
        disabled={disabled}
        onDrop={onDrop}
      >
        {children}
      </DropZone>
    </div>
  );
}

/**
 * Champ de recherche de Fichiers. Le texte part dans l'état de l'historique 250 ms après la frappe ; vider le
 * champ revient où l'on était.
 */
function DriveSearch({ pathname, state }: { pathname: string; state: unknown }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { history } = useRouter();
  const searching = placeOf(pathname).kind === 'search';
  const { q, from } = searching ? searchStateOf(state) : { q: '', from: false };
  const [typed, setTyped] = useState(q);
  // Un changement de page qui ne vient pas de la frappe remet le champ à ce que dit la page.
  const here = `${pathname}\n${q}`;
  const [synced, setSynced] = useState(here);
  const [sent, setSent] = useState<string | null>(null);
  if (here !== synced) {
    setSynced(here);
    setSent(null);
    if (q !== sent) setTyped(q);
  }

  const search = useStable((text: string) => {
    if (text === q) return;
    setSent(text);
    if (text !== '') {
      void navigate({
        to: '/drive/search',
        replace: searching,
        state: { driveSearch: { q: text, from: searching ? from : true } },
      });
    } else if (from) history.back();
    else void navigate({ to: '/drive', replace: true });
  });
  useEffect(() => {
    const text = typed.trim();
    const timer = setTimeout(
      () => {
        search(text);
      },
      text === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [typed, search]);

  return (
    <SearchField
      label={t('drive.search.label')}
      value={typed}
      maxLength={MAX_SEARCH_LENGTH}
      onChange={setTyped}
    />
  );
}
