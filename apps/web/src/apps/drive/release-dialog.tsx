import { Alert, Button, Dialog, useAnnounce } from '@newgate/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../../lib/api.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useRefreshDrive } from './queries.ts';

export interface ReleaseDialogProps {
  nodeId: string;
  name: string;
  /** Une version précise (panneau des versions) ; absent : le contenu courant. */
  versionId?: string;
  /** Date de cette version, déjà mise en forme : elle s'ajoute au titre. */
  versionDate?: string;
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}

/**
 * Libération d'un contenu que l'antivirus n'a pas pu analyser (D-90). Le focus va sur « Annuler », l'action
 * prudente. La requête une fois partie, « Libérer » et « Annuler » sont inactifs (`aria-disabled` : le focus
 * reste en place), et Échap est annulé (`dismissible={false}` : l'événement `cancel` du `<dialog>` est refusé) tant que la requête est en vol : le dialogue reste ouvert, avec son focus et son erreur éventuelle.
 */
export function ReleaseDialog({
  nodeId,
  name,
  versionId,
  versionDate,
  onClose,
  returnFocusTo,
}: ReleaseDialogProps) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const release = async () => {
    if (busy || !online) return;
    setBusy(true);
    setError(null);
    try {
      await api.releaseDriveContent(nodeId, versionId);
    } catch (caught) {
      setError(caught);
      setBusy(false);
      // L'état a pu changer : relire pour que la ligne dise le vrai.
      if (caught instanceof ApiError && caught.status === 409) await refresh();
      return;
    }
    announce(t('drive.scan.releaseDialog.done', { name }));
    await refresh();
    onClose();
  };

  const stale = error instanceof ApiError && error.type === '/problems/not-releasable';
  return (
    <Dialog
      open
      title={
        versionDate === undefined
          ? t('drive.scan.releaseDialog.title')
          : t('drive.scan.releaseDialog.titleAt', { date: versionDate })
      }
      dismissible={!busy}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
      <p className="text-muted">{t('drive.scan.releaseDialog.body')}</p>
      {error !== null && (
        <Alert tone="error">
          {stale ? t('drive.scan.releaseDialog.stale') : problemMessage(t, error)}
        </Alert>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="secondary"
          data-autofocus=""
          aria-disabled={busy}
          className={busy ? 'cursor-not-allowed opacity-60' : ''}
          onClick={() => {
            if (!busy) onClose();
          }}
        >
          {t('common.dialog.cancel')}
        </Button>
        <Button
          aria-disabled={busy || !online}
          className={busy || !online ? 'cursor-not-allowed opacity-60' : ''}
          onClick={() => void release()}
        >
          {t('drive.scan.releaseDialog.confirm')}
        </Button>
      </div>
      {!online && <p className="text-sm text-muted">{t('drive.offline')}</p>}
    </Dialog>
  );
}

/** Avertissement avant de télécharger une menace que l'administration a libérée (D-90). */
export function InfectedDownloadDialog({
  name,
  signature,
  onConfirm,
  onClose,
  returnFocusTo,
}: {
  name: string;
  signature: string | null;
  onConfirm: () => void;
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}) {
  const { t } = useTranslation();
  return (
    <Dialog
      open
      title={t('drive.scan.warnDialog.title')}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
      <p className="text-muted [overflow-wrap:anywhere]">
        {signature === null
          ? t('drive.scan.warnDialog.bodyNoSignature')
          : t('drive.scan.warnDialog.body', { signature })}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" data-autofocus="" onClick={onClose}>
          {t('common.dialog.cancel')}
        </Button>
        <Button
          variant="danger"
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {t('drive.scan.warnDialog.confirm')}
        </Button>
      </div>
    </Dialog>
  );
}
