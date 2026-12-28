// Parcours des dossiers dans un dialogue : le dossier ouvert, son parent, ses sous-dossiers.
import { Button, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';
import { driveKeys, useDriveNode, useDriveRoot } from './queries.ts';

const NONE: ReadonlySet<string> = new Set();

export function FolderPicker({
  folderId,
  onOpen,
  hidden = NONE,
  toRoot = false,
  grabFocus = false,
}: {
  folderId: string;
  onOpen: (folderId: string) => void;
  /** Dossiers qui ne se proposent pas. */
  hidden?: ReadonlySet<string>;
  /** En haut de ce qu'un autre partage, « Dossier parent » mène à ses propres fichiers. */
  toRoot?: boolean;
  /** Le parcours remplace le bouton qui l'a ouvert : il prend le focus. */
  grabFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const folder = useDriveNode(folderId);
  const root = useDriveRoot();
  const folders = useQuery({
    queryKey: driveKeys.picker(folderId),
    queryFn: async () => {
      const found: DriveNode[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.listDriveChildren(folderId, cursor);
        found.push(...page.items.filter((n) => n.kind === 'folder'));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      return found;
    },
  });
  const current =
    folder.data === undefined ? '' : folder.data.name === '' ? t('drive.root') : folder.data.name;
  const open = folders.data?.filter((f) => !hidden.has(f.nodeId)) ?? [];
  const parent =
    folder.data?.parentId ??
    (toRoot && folder.data !== undefined && folder.data.owner !== null
      ? root.data?.nodeId
      : undefined);
  // Le bouton « Ouvrir X » disparaît avec la liste : le focus va au nom du dossier ouvert.
  const currentLine = useRef<HTMLParagraphElement>(null);
  const navigated = useRef(grabFocus);
  useEffect(() => {
    if (navigated.current && folder.data?.nodeId === folderId) currentLine.current?.focus();
  }, [folderId, folder.data]);
  const go = (id: string) => {
    navigated.current = true;
    onOpen(id);
  };

  return (
    <>
      <p
        ref={currentLine}
        tabIndex={-1}
        className="font-medium outline-none [overflow-wrap:anywhere]"
      >
        {t('drive.dialog.current', { name: current })}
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
          {open.map((f) => (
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
          {open.length === 0 && <li className="text-muted">{t('drive.dialog.noFolders')}</li>}
        </ul>
      )}
    </>
  );
}
