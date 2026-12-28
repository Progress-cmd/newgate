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
  useAnnounce,
} from '@newgate/ui';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DOCUMENT_KINDS, type DocumentKind, TEXT_KINDS, type TextKind } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { readDroppedTree } from '../../lib/read-dropped-tree.ts';
import { useServices } from '../../lib/services.ts';
import type { UploadItem } from '../../lib/upload.ts';
import { useStable } from '../../lib/use-stable.ts';
import { usePageActions } from '../../shell/page-actions.tsx';
import { HistorySearch } from '../../shell/history-search.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { ArchiveJobsPanel } from './archive-jobs.tsx';
import { DrivePageContext, type DrivePageTools } from './drive-context.ts';
import { DriveSections } from './drive-sidebar.tsx';
import {
  FavoritesView,
  MAX_SEARCH_LENGTH,
  RecentView,
  SearchView,
  SharedView,
} from './flat-views.tsx';
import { FilterDialog } from './filter-dialog.tsx';
import { countFilters, type SearchFilters } from './filters.ts';
import { FolderView } from './folder-view.tsx';
import { NameDialog } from '../../shell/name-dialog.tsx';
import { type Place, placeOf, searchStateOf } from './place.ts';
import { useDriveNode, useDriveRoot, useDriveUsage, useRefreshDrive } from './queries.ts';
import { TrashView } from './trash-view.tsx';
import { UploadsPanel } from './uploads-panel.tsx';
import { dropFolderOf } from '../../lib/use-drag-to-folder.ts';

/** Documents à créer : les textes n'attendent rien, les autres un éditeur Office. */
const isTextKind = (kind: DocumentKind | TextKind): kind is TextKind =>
  kind === 'text' || kind === 'markdown';

const DOCUMENT_ICONS: Record<DocumentKind | TextKind, IconName> = {
  text: 'text',
  markdown: 'text',
  document: 'document',
  spreadsheet: 'spreadsheet',
  presentation: 'presentation',
};

const TITLES: Partial<Record<Place['kind'], string>> = {
  trash: 'drive.trashPage.title',
  shared: 'drive.sharing.title',
};

const supportsFolders = () => 'webkitdirectory' in document.createElement('input');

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
  const searchPlace = useSearchPlace(pathname, state);
  const root = useDriveRoot();
  const folderId = place.kind === 'folder' ? place.folderId : root.data?.nodeId;
  const inFolder = place.kind === 'root' || place.kind === 'folder';
  const folder = useDriveNode(inFolder ? folderId : undefined);
  // Où vont les nouveautés : le dossier affiché, sinon « Mes fichiers ».
  const readOnly = inFolder && folder.data?.access === 'viewer';
  const target = inFolder ? (readOnly ? undefined : folder.data?.nodeId) : root.data?.nodeId;
  const nameOf = (n: { name: string } | undefined) =>
    n === undefined ? t('drive.title') : n.name === '' ? t('drive.root') : n.name;
  const targetName = inFolder ? nameOf(folder.data) : t('drive.root');

  const page = usePageActions(pathname);
  const { report: setError } = page;
  const [creating, setCreating] = useState<'folder' | DocumentKind | TextKind | null>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const [folderUpload] = useState(supportsFolders);
  const focusTarget = useRef<string | null>(null);

  // Le champ « dossier » n'est pas un attribut connu de React.
  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
  }, [folderUpload]);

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
  const { notify, exclusive, busy, report, reportFailures } = page;
  const tools = useMemo<DrivePageTools>(
    () => ({
      can: { editor, previewable },
      notify,
      exclusive,
      busy,
      report,
      reportFailures,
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
    [editor, previewable, notify, exclusive, busy, report, reportFailures, uploadDropped],
  );

  const title = inFolder
    ? nameOf(folder.data)
    : t(TITLES[place.kind] ?? `drive.${place.kind}`, {
        // La recherche dit son texte dans la page, pas dans le titre de l'onglet.
        defaultValue: t('drive.search.empty'),
      });

  return (
    <ShellLayout
      user={user}
      title={t('drive.pageTitle', {
        name: place.kind === 'search' ? t('drive.search.empty') : title,
      })}
      search={<DriveSearch key="search" pathname={pathname} {...searchPlace} start={folderId} />}
      sidebar={{
        label: t('nav.menu'),
        // En lecture seule, le bouton flottant ne ferait que masquer la liste.
        actionOnlyWide: readOnly,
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
              {[...(editor ? DOCUMENT_KINDS : []), ...TEXT_KINDS].map((kind) => (
                <MenuItem
                  key={kind}
                  onSelect={() => {
                    setCreating(kind);
                  }}
                >
                  <Icon name={DOCUMENT_ICONS[kind]} size={18} />
                  {t(isTextKind(kind) ? `drive.text.${kind}` : `drive.office.${kind}`)}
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
        content: (
          <DriveSections
            current={place.kind}
            foreign={inFolder && folder.data !== undefined && folder.data.owner !== null}
          />
        ),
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
          // En lecture seule, un sous-dossier peut être ouvert en modification : la zone reste, et dit pourquoi.
          disabled={!online || place.kind === 'trash' || (target === undefined && !readOnly)}
          readOnly={readOnly}
          hinted={inFolder && !readOnly}
          onDrop={(data, element) => {
            const into = dropFolderOf(element) ?? target;
            if (into !== undefined) uploadDropped(into, data);
          }}
        >
          <div className="flex flex-col gap-4">
            {!online && <Alert tone="info">{t('drive.offline')}</Alert>}
            {page.alerts}
            <ArchiveJobsPanel />
            {place.kind === 'trash' ? (
              <TrashView />
            ) : place.kind === 'shared' ? (
              <SharedView />
            ) : place.kind === 'recent' ? (
              <RecentView />
            ) : place.kind === 'favorites' ? (
              <FavoritesView />
            ) : place.kind === 'search' ? (
              <SearchView
                q={searchPlace.q}
                filters={searchPlace.filters}
                onFilters={(filters) => {
                  searchPlace.search({ filters });
                }}
              />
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
        {page.toast}
      </DrivePageContext>

      {creating !== null && target !== undefined && (
        <NameDialog
          open
          help={t('drive.dialog.nameHelp')}
          title={
            creating === 'folder'
              ? t('drive.dialog.newFolderTitle')
              : t(
                  isTextKind(creating)
                    ? `drive.text.newTitle.${creating}`
                    : `drive.office.newTitle.${creating}`,
                )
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
            await navigate({
              to: isTextKind(creating) ? '/drive/text/$fileId' : '/drive/edit/$fileId',
              params: { fileId: created.nodeId },
            });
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
  readOnly,
  onDrop,
  children,
}: {
  name: string;
  disabled: boolean;
  hinted: boolean;
  /** Le dossier affiché ne reçoit rien ; un dossier de sa liste, peut-être. */
  readOnly: boolean;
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
        activeLabel={
          readOnly && over === null
            ? t('drive.readOnlyFolder')
            : t('drive.dropActive', { name: over ?? name })
        }
        disabled={disabled}
        onDrop={onDrop}
      >
        {children}
      </DropZone>
    </div>
  );
}

/**
 * La recherche affichée, et de quoi la changer. Sans plus rien à chercher, on revient où l'on était. Un filtre changé
 * sur place remplace la page ; choisi ailleurs, il en ouvre une.
 */
function useSearchPlace(pathname: string, state: unknown) {
  const navigate = useNavigate();
  const { history } = useRouter();
  const searching = placeOf(pathname).kind === 'search';
  const { q, filters, from } = searchStateOf(searching ? state : undefined);
  return {
    q,
    filters,
    search: (next: { q?: string; filters?: SearchFilters }) => {
      const wanted = { q, filters, ...next };
      if (wanted.q !== '' || countFilters(wanted.filters) > 0) {
        void navigate({
          to: '/drive/search',
          replace: searching,
          state: { driveSearch: { ...wanted, from: searching ? from : true } },
        });
      } else if (!searching) return;
      else if (from) history.back();
      else void navigate({ to: '/drive', replace: true });
    },
  };
}

/** Champ de recherche de Fichiers et son bouton « Filtres ». */
function DriveSearch({
  pathname,
  q,
  filters,
  search,
  start,
}: ReturnType<typeof useSearchPlace> & { pathname: string; start: string | undefined }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const count = countFilters(filters);
  const label = count === 0 ? t('drive.filters.button') : t('drive.filters.buttonCount', { count });
  return (
    <div className="flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <HistorySearch
          label={t('drive.search.label')}
          maxLength={MAX_SEARCH_LENGTH}
          pathname={pathname}
          q={q}
          onSearch={(text) => {
            search({ q: text });
          }}
          onClear={() => {
            search({ q: '' });
          }}
        />
      </div>
      <button
        type="button"
        data-filters=""
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        className="relative inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-2 rounded-md border border-border bg-bg px-2 text-text hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11"
        onClick={() => {
          setOpen(true);
        }}
      >
        <Icon name="filter" size={18} />
        <span className="max-lg:hidden">{t('drive.filters.button')}</span>
        {count > 0 && (
          <span className="inline-flex size-5 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-text">
            {count}
          </span>
        )}
      </button>
      {open && (
        <FilterDialog
          filters={filters}
          start={start}
          onClose={() => {
            setOpen(false);
          }}
          onApply={(chosen) => {
            setOpen(false);
            search({ filters: chosen });
          }}
        />
      )}
    </div>
  );
}
