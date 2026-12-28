// Parcours des dossiers dans un dialogue : le dossier ouvert, son parent, ses sous-dossiers.
import { Alert, Button, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveNode } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { driveKeys, useDriveNode, useDriveRoot } from './queries.ts';

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

const NONE: ReadonlySet<string> = new Set();

/** « Partagés avec moi » : ce n'est pas un dossier, mais on y passe pour atteindre ceux des autres. */
export const SHARED = 'shared';

export function FolderPicker({
  folderId,
  onOpen,
  hidden = NONE,
  withShared = false,
  grabFocus = false,
}: {
  folderId: string;
  onOpen: (folderId: string) => void;
  /** Dossiers qui ne se proposent pas. */
  hidden?: ReadonlySet<string>;
  /** Mène aussi aux dossiers que d'autres partagent (`SHARED`), et permet d'en revenir. */
  withShared?: boolean;
  /** Le parcours remplace le bouton qui l'a ouvert : il prend le focus. */
  grabFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const inShared = folderId === SHARED;
  const folder = useDriveNode(inShared ? undefined : folderId);
  const root = useDriveRoot();
  const folders = useQuery({
    queryKey: driveKeys.picker(folderId),
    queryFn: async () => {
      const found: DriveNode[] = [];
      let cursor: string | undefined;
      do {
        const page = inShared
          ? await api.listDriveShared(cursor)
          : await api.listDriveChildren(folderId, cursor);
        found.push(...page.items.filter((n) => n.kind === 'folder'));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return found;
    },
  });
  const ready = inShared || folder.data !== undefined;
  const current = inShared
    ? t('drive.sharing.title')
    : folder.data === undefined || folder.data.name === ''
      ? t('drive.root')
      : folder.data.name;
  const failed = [folder, folders].find(
    (read) => read.isError && (read.data === undefined || isGone(read.error)),
  );
  const items = [
    ...(withShared && folder.data?.kind === 'root'
      ? [{ nodeId: SHARED, name: t('drive.sharing.title') }]
      : []),
    ...(folders.data?.filter((f) => !hidden.has(f.nodeId)) ?? []),
  ];
  const parent = inShared
    ? root.data?.nodeId
    : (folder.data?.parentId ??
      (withShared && folder.data !== undefined && folder.data.owner !== null ? SHARED : undefined));
  // Le bouton « Ouvrir X » disparaît avec la liste : le focus va au nom du dossier ouvert.
  const currentLine = useRef<HTMLParagraphElement>(null);
  const navigated = useRef(grabFocus);
  useEffect(() => {
    if (navigated.current && ready) currentLine.current?.focus();
  }, [folderId, ready]);
  const go = (id: string) => {
    navigated.current = true;
    onOpen(id);
  };
  const rootId = root.data?.nodeId;

  if (failed !== undefined) {
    return (
      <>
        <Alert tone="error">
          {isGone(failed.error) ? t('drive.folderNotFound') : problemMessage(t, failed.error)}
        </Alert>
        {withShared && rootId !== undefined && rootId !== folderId && (
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                go(rootId);
              }}
            >
              {t('drive.dialog.open', { name: t('drive.root') })}
            </Button>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <p
        ref={currentLine}
        tabIndex={-1}
        className="font-medium outline-none [overflow-wrap:anywhere]"
      >
        {ready && t('drive.dialog.current', { name: current })}
      </p>
      {parent !== undefined && (
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              go(parent);
            }}
          >
            {t('drive.dialog.up')}
          </Button>
        </div>
      )}
      {folders.data === undefined ? (
        <Spinner label={t('app.loading')} />
      ) : (
        <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
          {items.map((f) => (
            <li key={f.nodeId}>
              <Button
                variant="ghost"
                className="w-full justify-start [overflow-wrap:anywhere]"
                onClick={() => {
                  go(f.nodeId);
                }}
              >
                {t('drive.dialog.open', { name: f.name })}
              </Button>
            </li>
          ))}
          {items.length === 0 && <li className="text-muted">{t('drive.dialog.noFolders')}</li>}
        </ul>
      )}
    </>
  );
}
