import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { driveKeys, useDriveNode } from './queries.ts';

export interface MoveDialogProps {
  /** Un ou plusieurs éléments. */
  nodes: readonly DriveNode[];
  onClose: () => void;
  /** Déplace dans ce dossier ; une erreur reste affichée dans le dialogue. */
  onMove: (folderId: string, folderName: string) => Promise<void>;
  returnFocusTo?: () => HTMLElement | null | undefined;
}

/** Choix d'une destination : navigation dans l'arborescence, puis « Déplacer dans « X » ». */
export function MoveDialog({ nodes, onClose, onMove, returnFocusTo }: MoveDialogProps) {
  const { t } = useTranslation();
  const [first] = nodes;
  const [busy, setBusy] = useState(false);
  if (first === undefined) return null;
  return (
    <Dialog
      open
      title={
        nodes.length === 1
          ? t('drive.dialog.moveTitle', { name: first.name })
          : t('drive.dialog.moveManyTitle', { count: nodes.length })
      }
      onClose={onClose}
      // Une demande partie doit pouvoir dire son échec ici.
      dismissible={!busy}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <Picker
        nodes={nodes}
        start={first.parentId ?? ''}
        onClose={onClose}
        onMove={onMove}
        busy={busy}
        setBusy={setBusy}
      />
    </Dialog>
  );
}

function Picker({
  nodes,
  start,
  onClose,
  onMove,
  busy,
  setBusy,
}: Pick<MoveDialogProps, 'nodes' | 'onClose' | 'onMove'> & {
  start: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const [folderId, setFolderId] = useState(start);
  const [error, setError] = useState<unknown>(null);
  const whyId = useId();
  const folder = useDriveNode(folderId);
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
  const name = (n: { name: string; kind?: string }) => (n.name === '' ? t('drive.root') : n.name);
  const current = folder.data === undefined ? '' : name(folder.data);
  const same = nodes.every((n) => n.parentId === folderId);
  const readOnly = folder.data?.access === 'viewer';
  const refused = same || readOnly;
  // Un dossier n'entre pas dans lui-même : ceux qu'on déplace ne s'ouvrent pas.
  const moving = new Set(nodes.map((n) => n.nodeId));
  const open = folders.data?.filter((f) => !moving.has(f.nodeId)) ?? [];
  // Le bouton « Ouvrir X » disparaît avec la liste : le focus va au nom du dossier ouvert.
  const currentLine = useRef<HTMLParagraphElement>(null);
  const navigated = useRef(false);
  useEffect(() => {
    if (navigated.current && folder.data?.nodeId === folderId) currentLine.current?.focus();
  }, [folderId, folder.data]);

  const move = async () => {
    if (refused || busy || folder.data === undefined) return;
    setBusy(true);
    try {
      await onMove(folderId, current);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p
        ref={currentLine}
        tabIndex={-1}
        className="font-medium outline-none [overflow-wrap:anywhere]"
      >
        {t('drive.dialog.current', { name: current })}
      </p>
      {folder.data?.parentId != null && (
        <div>
          <Button
            variant="secondary"
            onClick={() => {
              if (folder.data?.parentId == null) return;
              navigated.current = true;
              setFolderId(folder.data.parentId);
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
                  navigated.current = true;
                  setFolderId(f.nodeId);
                }}
              >
                {t('drive.dialog.open', { name: f.name })}
              </Button>
            </li>
          ))}
          {open.length === 0 && <li className="text-muted">{t('drive.dialog.noFolders')}</li>}
        </ul>
      )}
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {refused && (
        <p id={whyId} className="text-sm text-muted">
          {readOnly
            ? t('drive.readOnlyFolder')
            : t(nodes.length === 1 ? 'drive.dialog.sameFolder' : 'drive.dialog.sameFolderMany')}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('common.dialog.cancel')}
        </Button>
        <Button
          aria-disabled={refused || busy || folder.data === undefined}
          aria-describedby={refused ? whyId : undefined}
          className="[overflow-wrap:anywhere] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          onClick={() => void move()}
        >
          {t('drive.dialog.moveHere', { name: current })}
        </Button>
      </div>
    </div>
  );
}
