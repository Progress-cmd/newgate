import { Alert, Button, Dialog, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { driveKeys, useDriveNode } from './queries.ts';

export interface MoveDialogProps {
  node: DriveNode | null;
  onClose: () => void;
  /** Après le déplacement, avec le nom du dossier de destination. */
  onMoved: (node: DriveNode, target: string) => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}

/** Choix d'une destination : navigation dans l'arborescence, puis « Déplacer dans « X » ». */
export function MoveDialog({ node, onClose, onMoved, returnFocusTo }: MoveDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={node !== null}
      title={t('drive.dialog.moveTitle', { name: node?.name ?? '' })}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      {node !== null && <Picker node={node} onClose={onClose} onMoved={onMoved} />}
    </Dialog>
  );
}

function Picker({
  node,
  onClose,
  onMoved,
}: {
  node: DriveNode;
  onClose: () => void;
  onMoved: (node: DriveNode, target: string) => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const [folderId, setFolderId] = useState(node.parentId ?? '');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const sameId = useId();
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
  const same = folderId === node.parentId;
  // Le bouton « Ouvrir X » disparaît avec la liste : le focus va au nom du dossier ouvert.
  const currentLine = useRef<HTMLParagraphElement>(null);
  const navigated = useRef(false);
  useEffect(() => {
    if (navigated.current && folder.data?.nodeId === folderId) currentLine.current?.focus();
  }, [folderId, folder.data]);

  const move = async () => {
    if (same || busy) return;
    setBusy(true);
    try {
      const moved = await api.updateDriveNode(node.nodeId, { parentId: folderId });
      onMoved(moved, current);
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
          {folders.data
            .filter((f) => f.nodeId !== node.nodeId)
            .map((f) => (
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
          {folders.data.every((f) => f.nodeId === node.nodeId) && (
            <li className="text-muted">{t('drive.dialog.noFolders')}</li>
          )}
        </ul>
      )}
      {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
      {same && (
        <p id={sameId} className="text-sm text-muted">
          {t('drive.dialog.sameFolder')}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('drive.dialog.cancel')}
        </Button>
        <Button
          aria-disabled={same || busy}
          aria-describedby={same ? sameId : undefined}
          className="[overflow-wrap:anywhere] aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
          onClick={() => void move()}
        >
          {t('drive.dialog.moveHere', { name: current })}
        </Button>
      </div>
    </div>
  );
}
