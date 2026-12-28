import { Alert, Button, Dialog } from '@newgate/ui';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { FolderPicker } from './folder-picker.tsx';
import { useDriveNode } from './queries.ts';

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
  const [folderId, setFolderId] = useState(start);
  const [error, setError] = useState<unknown>(null);
  const whyId = useId();
  const folder = useDriveNode(folderId);
  const name = (n: { name: string; kind?: string }) => (n.name === '' ? t('drive.root') : n.name);
  const current = folder.data === undefined ? '' : name(folder.data);
  const same = nodes.every((n) => n.parentId === folderId);
  const readOnly = folder.data?.access === 'viewer';
  const refused = same || readOnly;
  // Un dossier n'entre pas dans lui-même : ceux qu'on déplace ne s'ouvrent pas.
  const moving = new Set(nodes.map((n) => n.nodeId));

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
      <FolderPicker folderId={folderId} onOpen={setFolderId} hidden={moving} />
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
