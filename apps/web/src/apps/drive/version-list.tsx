import { Alert, Button, Spinner, useAnnounce, cx } from '@newgate/ui';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode, DriveVersion } from '../../lib/api.ts';
import { ApiError } from '../../lib/api.ts';
import { formatBytes, formatPreciseDate } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useDriveVersions, useRefreshDrive } from './queries.ts';
import { InfectedDownloadDialog, ReleaseDialog } from './release-dialog.tsx';
import {
  ScanMention,
  scanPresentation,
  type DownloadReason,
  useScanAnnouncements,
  useScanPolling,
} from './scan-status.tsx';
import { startDownload } from './start-download.ts';

/**
 * En sortant de l'éditeur, Collabora enregistre une dernière fois puis rend le fichier : quelques
 * secondes pendant lesquelles `core` refuse la restauration. On réessaie le temps qu'il le rende.
 */
const EDITOR_RELEASE = { everyMs: 1_000, forMs: 15_000 };

const isFileInUse = (error: unknown) =>
  error instanceof ApiError && error.type === '/problems/file-in-use';

/** Versions d'un fichier : dans leur dialogue, ou dans le panneau de détails. */
export function VersionList({
  node,
  onClose,
  canRestore,
}: {
  node: Pick<DriveNode, 'nodeId' | 'name'>;
  /** Dans un dialogue : le bouton qui le ferme suit la liste. */
  onClose?: () => void;
  canRestore: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshDrive();
  const versions = useDriveVersions(node.nodeId);
  const [confirming, setConfirming] = useState<DriveVersion | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [waitingEditor, setWaitingEditor] = useState(false);
  const [releasing, setReleasing] = useState<DriveVersion | null>(null);
  const [warning, setWarning] = useState<DriveVersion | null>(null);
  const mounted = useRef(true);
  const cancelButton = useRef<HTMLButtonElement>(null);
  // Reprend le focus après la confirmation : le bouton « Fermer », ou la liste dans le panneau.
  const closeButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const inDialog = onClose !== undefined;
  const wasConfirming = useRef(false);

  // Une version qui attend son verdict : relire jusqu'à son arrivée, puis l'annoncer (D-90).
  useScanPolling(
    versions.data?.some((v) => v.scan.status === 'pending') ?? false,
    () => void versions.refetch(),
  );
  const announced = useMemo(
    () =>
      (versions.data ?? []).map((v) => ({
        // Le contenu courant change d'identité avec sa date : une restauration n'est pas un verdict.
        key: v.versionId ?? `current:${v.at}`,
        name: t('drive.scan.versionOf', { date: formatPreciseDate(v.at, i18n.language) }),
        scan: v.scan,
      })),
    [versions.data, t, i18n.language],
  );
  useScanAnnouncements(announced);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // La confirmation remplace la liste : le focus suit, à l'aller comme au retour.
  useEffect(() => {
    if (confirming !== null) cancelButton.current?.focus();
    else if (wasConfirming.current) (closeButton.current ?? list.current)?.focus();
    wasConfirming.current = confirming !== null;
  }, [confirming]);

  const download = async (version: DriveVersion) => {
    setError(null);
    try {
      const { url } = await api.issueDriveDownload(node.nodeId, version.versionId ?? undefined);
      startDownload(url);
    } catch (caught) {
      setError(caught);
      // La version a pu disparaître entre-temps : ne plus la proposer.
      await refresh();
    }
  };

  const restore = async (versionId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const giveUpAt = Date.now() + EDITOR_RELEASE.forMs;
    // Lu par une fonction : le dialogue peut être fermé pendant chaque attente.
    const closed = () => !mounted.current;
    for (;;) {
      try {
        await api.restoreDriveVersion(node.nodeId, versionId);
        if (!closed()) announce(t('drive.versions.restored'));
        break;
      } catch (caught) {
        if (closed()) return;
        if (!isFileInUse(caught) || Date.now() >= giveUpAt) {
          setError(caught);
          break;
        }
        setWaitingEditor(true);
        await new Promise((resolve) => setTimeout(resolve, EDITOR_RELEASE.everyMs));
        if (closed()) return;
      }
    }
    if (closed()) return;
    setWaitingEditor(false);
    // Relu même après un refus : la version a pu disparaître entre-temps.
    await refresh();
    setBusy(false);
    setConfirming(null);
  };

  const problem = error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>;
  const date = (version: DriveVersion) => formatPreciseDate(version.at, i18n.language);

  if (confirming !== null) {
    const { versionId } = confirming;
    return (
      <>
        <p className="font-medium">{t('drive.versions.confirmAt', { date: date(confirming) })}</p>
        <p className="text-muted">{t('drive.versions.confirmText')}</p>
        <p role="status" className="text-muted">
          {waitingEditor && t('drive.versions.waitingEditor')}
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            ref={cancelButton}
            variant="secondary"
            // La restauration est partie : trop tard pour annuler. aria-disabled garde le focus en place.
            aria-disabled={busy}
            className={busy ? 'cursor-not-allowed opacity-60' : ''}
            onClick={() => {
              if (!busy) setConfirming(null);
            }}
          >
            {t('common.dialog.cancel')}
          </Button>
          <Button
            disabled={versionId === null}
            aria-disabled={busy}
            className={busy ? 'cursor-not-allowed opacity-60' : ''}
            onClick={() => {
              if (versionId !== null) void restore(versionId);
            }}
          >
            {t('drive.versions.restore')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      {problem}
      {!canRestore && <p className="text-muted">{t('drive.versions.fromEditor')}</p>}
      {versions.isPending ? (
        <Spinner label={t('app.loading')} />
      ) : versions.isError ? (
        <Alert tone="error">{problemMessage(t, versions.error)}</Alert>
      ) : (
        <ul
          ref={list}
          tabIndex={-1}
          aria-label={t('drive.versions.open')}
          className={cx(
            'flex flex-col divide-y divide-border outline-none',
            inDialog && 'max-h-[50vh] overflow-y-auto',
          )}
        >
          {versions.data.map((version) => (
            <VersionRow
              key={version.versionId ?? 'current'}
              version={version}
              date={date(version)}
              canRestore={canRestore}
              onDownload={() => {
                // Une menace libérée par l'administration : confirmer d'abord, sur tout chemin de téléchargement.
                if (scanPresentation(version.scan).confirmDownload) setWarning(version);
                else void download(version);
              }}
              onRestore={() => {
                setError(null);
                setConfirming(version);
              }}
              onRelease={() => {
                setReleasing(version);
              }}
            />
          ))}
        </ul>
      )}
      {warning !== null && (
        <InfectedDownloadDialog
          name={node.name}
          signature={warning.scan.signature}
          returnFocusTo={() => closeButton.current ?? list.current}
          onConfirm={() => void download(warning)}
          onClose={() => {
            setWarning(null);
          }}
        />
      )}
      {releasing !== null && (
        <ReleaseDialog
          nodeId={node.nodeId}
          name={node.name}
          {...(releasing.versionId === null ? {} : { versionId: releasing.versionId })}
          versionDate={date(releasing)}
          onClose={() => {
            setReleasing(null);
          }}
        />
      )}
      {inDialog && (
        <div className="flex justify-end">
          <Button ref={closeButton} data-autofocus="" variant="secondary" onClick={onClose}>
            {t('drive.versions.close')}
          </Button>
        </div>
      )}
    </>
  );
}

/** Pourquoi on ne restaure pas cette version (même règle que le téléchargement : D-90). */
const RESTORE_REASON: Record<DownloadReason, string> = {
  uploaderOnly: 'versionPending',
  uploaderOnlyAlways: 'versionUploaderOnly',
  infected: 'versionInfected',
  releaseFirst: 'versionReleaseFirst',
  unscannable: 'versionUnscannable',
};

const UNAVAILABLE = 'cursor-not-allowed opacity-60';

function VersionRow({
  version,
  date,
  canRestore,
  onDownload,
  onRestore,
  onRelease,
}: {
  version: DriveVersion;
  date: string;
  canRestore: boolean;
  onDownload: () => void;
  onRestore: () => void;
  onRelease: () => void;
}) {
  const { t, i18n } = useTranslation();
  const downloadReason = useId();
  const restoreReason = useId();
  const access = scanPresentation(version.scan);
  const downloadable = access.download.ok;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-medium">
          <time dateTime={version.at}>{date}</time>
          {version.versionId === null && ` · ${t('drive.versions.current')}`}
        </p>
        <p className="text-sm text-muted">
          {version.authorName === '' ? t('drive.versions.unknownAuthor') : version.authorName}
          {' · '}
          {formatBytes(version.sizeBytes, i18n.language)}
        </p>
        {access.mention !== null && (
          <div className="mt-1">
            <ScanMention scan={version.scan} />
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {access.canRelease && (
          <Button
            variant="secondary"
            aria-label={t('drive.scan.releaseAt', { date })}
            onClick={onRelease}
          >
            {t('drive.scan.release')}
          </Button>
        )}
        <Button
          variant="secondary"
          aria-label={t('drive.versions.downloadAt', { date })}
          aria-disabled={downloadable ? undefined : true}
          aria-describedby={downloadable ? undefined : downloadReason}
          className={downloadable ? '' : UNAVAILABLE}
          onClick={() => {
            if (downloadable) onDownload();
          }}
        >
          {t('drive.download')}
        </Button>
        {canRestore && version.versionId !== null && (
          <Button
            variant="secondary"
            aria-label={t('drive.versions.restoreAt', { date })}
            aria-disabled={downloadable ? undefined : true}
            aria-describedby={downloadable ? undefined : restoreReason}
            className={downloadable ? '' : UNAVAILABLE}
            onClick={() => {
              if (downloadable) onRestore();
            }}
          >
            {t('drive.versions.restore')}
          </Button>
        )}
      </div>
      {!access.download.ok && (
        <div className="basis-full text-sm text-muted [overflow-wrap:anywhere]">
          <p id={downloadReason}>{t(`drive.scan.reason.${access.download.reason}`)}</p>
          {canRestore && version.versionId !== null && (
            <p id={restoreReason}>
              {t(`drive.scan.reason.${RESTORE_REASON[access.download.reason]}`)}
            </p>
          )}
        </div>
      )}
    </li>
  );
}
