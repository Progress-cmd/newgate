// Ce que les pages d'édition ont en commun, documents Office et textes : barre réduite, messages, attente de l'antivirus.
import { Button, Spinner, useAnnounce } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import {
  type ReactNode,
  type Ref,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveNode } from '../../lib/api.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { MAIN_ID } from '../../shell/page-layout.tsx';
import { useDocumentTitle } from '../../shell/use-document-title.ts';
import type { useDriveNode } from './queries.ts';
import { useScanPolling } from './scan-status.tsx';
import { startDownload } from './start-download.ts';

/** Le refus d'un contenu infecté ou non analysable, dit en clair ; null pour toute autre erreur. */
function scanRefusalText(t: (key: string) => string, error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.type === '/problems/file-infected') return t('drive.scan.blockedInfected');
  if (error.type === '/problems/file-unscannable') return t('drive.scan.blockedUnscannable');
  return null;
}

/** D'où vient un fichier dont le dossier n'est pas à montrer : partagé seul, sinon « Mes fichiers ». */
const topOf = (file: DriveNode | undefined) =>
  file !== undefined && file.owner !== null ? '/drive/shared' : '/drive';

function BackToFiles({ file }: { file: DriveNode | undefined }) {
  const { t } = useTranslation();
  return (
    <Button asChild variant="secondary">
      {typeof file?.parentId === 'string' ? (
        <Link to="/drive/$folderId" params={{ folderId: file.parentId }}>
          {t('drive.scan.backToFiles')}
        </Link>
      ) : (
        <Link to={topOf(file)}>{t('drive.scan.backToFiles')}</Link>
      )}
    </Button>
  );
}

/** Attente du verdict de l'antivirus avant d'ouvrir (D-90) : le serveur refuse tant que le contenu est `pending`. */
function ScanWait({
  fileId,
  file,
  node,
  retry,
}: {
  fileId: string;
  file: DriveNode | undefined;
  node: ReturnType<typeof useDriveNode>;
  retry: () => void;
}) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const online = useOnline();
  const heading = useRef<HTMLHeadingElement>(null);
  const [since] = useState(Date.now);
  const [slow, setSlow] = useState(false);
  const [round, setRound] = useState(0);
  // Seule une lecture postérieure au refus fait foi : le cache a pu garder un état plus ancien.
  const data = node.data;
  const status =
    data !== undefined && node.dataUpdatedAt >= since ? (data.scan?.status ?? 'clean') : 'pending';

  useScanPolling(status === 'pending', () => void node.refetch());
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSlow(true);
    }, SCAN_WAIT_SLOW_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [round]);
  const open = useEffectEvent(() => {
    announce(t('drive.scan.opening', { name: file?.name ?? '' }));
    retry();
  });
  useEffect(() => {
    if (status === 'clean') open();
  }, [status]);

  if (status === 'infected' || status === 'unscannable') {
    return (
      <EditorLayout file={file} headingRef={heading}>
        <Notice
          text={t(
            status === 'infected' ? 'drive.scan.blockedInfected' : 'drive.scan.blockedUnscannable',
          )}
        >
          <BackToFiles file={file} />
        </Notice>
      </EditorLayout>
    );
  }
  return (
    <EditorLayout file={file} headingRef={heading}>
      <div
        data-scan-wait={fileId}
        className="flex flex-1 flex-col items-center justify-center gap-4 p-4 text-center"
      >
        <Spinner
          label={t(
            !online
              ? 'drive.scan.offlineWait'
              : slow
                ? 'drive.scan.waitLong'
                : 'drive.scan.waitEditor',
          )}
        />
        {slow && (
          <div className="flex flex-wrap justify-center gap-2">
            <BackToFiles file={file} />
            <Button
              onClick={() => {
                setSlow(false);
                setRound((n) => n + 1);
              }}
            >
              {t('drive.scan.keepWaiting')}
            </Button>
          </div>
        )}
      </div>
    </EditorLayout>
  );
}

/** Au bout de ce délai, l'attente propose de revenir à la liste (le verdict est toujours attendu). */
const SCAN_WAIT_SLOW_MS = 60_000;

/** Barre réduite (retour, nom, actions), contenu sur toute la hauteur restante, lien vers la source. */
export function EditorLayout({
  file,
  title,
  status,
  hint,
  actions,
  headingRef,
  children,
}: {
  file: DriveNode | undefined;
  title?: string;
  /** Prend le titre en cible du focus (programmatique seulement). */
  headingRef?: Ref<HTMLHeadingElement>;
  /** Ce que fait l'éditeur, annoncé poliment ; affiché au-dessus de lui, pas dans la barre. */
  status?: string | undefined;
  /** Courte phrase au pied de la page, sans prendre de place à l'éditeur. */
  hint?: string | undefined;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const heading = title ?? file?.name ?? t('drive.title');
  useDocumentTitle(t('drive.pageTitle', { name: heading }));
  return (
    <div className="flex h-dvh flex-col bg-bg text-text">
      <header className="flex items-center gap-2 border-b border-border px-2 py-1">
        <Button asChild variant="ghost" className="shrink-0 px-2">
          {typeof file?.parentId === 'string' ? (
            <Link
              to="/drive/$folderId"
              params={{ folderId: file.parentId }}
              aria-label={t('drive.office.backLabel')}
              data-editor-back=""
            >
              {t('drive.office.back')}
            </Link>
          ) : (
            <Link to={topOf(file)} aria-label={t('drive.office.backLabel')} data-editor-back="">
              {t('drive.office.back')}
            </Link>
          )}
        </Button>
        <h1
          ref={headingRef}
          tabIndex={headingRef === undefined ? undefined : -1}
          className="min-w-0 flex-1 truncate text-md font-semibold outline-none focus-visible:underline"
          title={heading}
        >
          {heading}
        </h1>
        <p role="status" className="sr-only">
          {status}
        </p>
        {actions}
      </header>
      <main id={MAIN_ID} className="flex min-h-0 flex-1 flex-col">
        {children}
      </main>
      <footer className="flex flex-wrap items-center justify-between gap-x-3 border-t border-border px-2 text-sm text-muted">
        <Link to="/source" className="inline-flex min-h-6 items-center underline">
          {t('footer.source')}
        </Link>
        {hint !== undefined && <p className="text-text">{hint}</p>}
      </footer>
    </div>
  );
}

/**
 * Message d'erreur et ce qu'on peut y faire. `help` et `more` se replient sur un petit écran, où
 * l'éditeur doit garder sa place ; `warning` reste toujours visible. Sans eux, c'est `text` qui se
 * déplie à la place de `short`.
 */
export function Notice({
  text,
  short,
  warning,
  warningShort,
  help,
  more,
  onFocusLost,
  children,
}: {
  text: string;
  /** Titre d'une ligne pour un petit écran. */
  short?: string;
  warning?: string | undefined;
  warningShort?: string | undefined;
  help?: readonly string[];
  more?: ReactNode;
  /** Le message disparaît alors qu'il avait le focus. */
  onFocusLost?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const foldId = useId();
  const box = useRef<HTMLDivElement>(null);
  const lost = useEffectEvent(() => onFocusLost?.());
  useLayoutEffect(() => {
    const node = box.current;
    // Le nettoyage précède le retrait : le focus se lit encore.
    return () => {
      if (node?.contains(document.activeElement) === true) lost();
    };
  }, []);
  const folds = help !== undefined || more !== undefined;
  const textFolds = short !== undefined && !folds;
  const unfolded = textFolds && open;
  return (
    <div ref={box} data-editor-notice="" className="p-1 roomy:p-2">
      <div
        role="alert"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-danger bg-surface px-2 py-1 text-sm text-danger-text roomy:px-4 roomy:py-2 roomy:text-md"
      >
        {/* Sans titre court, la phrase garde 16rem : les boutons passent à la ligne au lieu de l'écraser. */}
        <div
          className={`min-w-0 font-medium ${short === undefined ? 'flex-[1_1_16rem]' : 'flex-1'} ${unfolded ? 'tight:basis-full' : ''}`}
        >
          {short !== undefined && !unfolded && (
            <p aria-hidden="true" className="roomy:hidden">
              {short}
            </p>
          )}
          <p
            id={textFolds ? foldId : undefined}
            className={short === undefined || unfolded ? '' : 'tight:sr-only'}
          >
            {text}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">{children}</div>
        {(warning !== undefined || folds || textFolds) && (
          <div
            className={`flex basis-full flex-wrap items-center justify-between gap-x-3 text-sm text-text ${textFolds ? 'roomy:hidden' : ''}`}
          >
            {warningShort !== undefined && (
              <p aria-hidden="true" className="roomy:hidden">
                {warningShort}
              </p>
            )}
            {warning !== undefined && (
              <p className={warningShort === undefined ? '' : 'tight:sr-only'}>{warning}</p>
            )}
            {(folds || textFolds) && (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={foldId}
                className="min-h-6 underline roomy:hidden"
                onClick={() => {
                  setOpen(!open);
                }}
              >
                {t(open ? 'drive.office.less' : 'drive.office.more')}
              </button>
            )}
          </div>
        )}
        {folds && (
          <div
            id={foldId}
            className={`${open ? 'flex' : 'hidden roomy:flex'} basis-full flex-wrap items-center justify-between gap-2 text-sm text-text`}
          >
            <div className="min-w-0 flex-[1_1_16rem]">
              {help?.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            {more}
          </div>
        )}
      </div>
    </div>
  );
}

/** Le dernier contenu enregistré dans NewGate, sans passer par l'éditeur. */
export function DownloadButton({
  fileId,
  label,
  macros,
}: {
  fileId: string;
  label: string;
  macros: boolean;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const download = async () => {
    setError(null);
    try {
      startDownload((await api.issueDriveDownload(fileId)).url);
      setDone(true);
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <>
      <Button variant="secondary" onClick={() => void download()}>
        {label}
      </Button>
      {error !== null && <p className="self-center text-sm">{problemMessage(t, error)}</p>}
      {macros && (
        <p role="status" className="self-center text-sm">
          {done && `${t('drive.scan.macros')}. ${t('drive.scan.macrosAdvice')}`}
        </p>
      )}
    </>
  );
}

/** Information qui n'empêche rien, retirée par la personne quand elle l'a lue. */
export function InfoBar({ text, children }: { text: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-surface px-2 py-1 text-sm text-text roomy:px-4">
      {/* Sous 16rem de texte, le bouton passe à la ligne au lieu de serrer la phrase. */}
      <p className="min-w-0 flex-[1_1_16rem]">{text}</p>
      {children}
    </div>
  );
}

export type Opening<T> =
  { status: 'pending' } | { status: 'open'; value: T } | { status: 'refused'; error: unknown };

/** Ouvre un fichier à modifier, hors du cache des requêtes : une relecture rechargerait l'éditeur. */
export function useOpening<T>(open: () => Promise<T>) {
  const [attempt, setAttempt] = useState(1);
  const [opening, setOpening] = useState<Opening<T>>({ status: 'pending' });
  const asked = useRef(0);
  const ask = useEffectEvent(open);
  useEffect(() => {
    if (asked.current === attempt) return;
    asked.current = attempt;
    ask().then(
      (value) => {
        setOpening({ status: 'open', value });
      },
      (error: unknown) => {
        setOpening({ status: 'refused', error });
      },
    );
  }, [attempt]);
  const retry = () => {
    setOpening({ status: 'pending' });
    setAttempt((n) => n + 1);
  };
  return { opening, attempt, retry };
}

/** Pourquoi un fichier ne s'ouvre pas, et ce qu'on peut y faire. */
export function RefusedOpening({
  fileId,
  file,
  node,
  error,
  reason,
  retry,
  above,
}: {
  fileId: string;
  file: DriveNode | undefined;
  node: ReturnType<typeof useDriveNode>;
  error: unknown;
  /** Ce fichier ne s'ouvrira pas mieux la fois suivante, et pourquoi ; nul pour une autre erreur. */
  reason: string | null;
  retry: () => void;
  above?: ReactNode;
}) {
  const { t } = useTranslation();
  if (error instanceof ApiError && error.status === 404) {
    return (
      <EditorLayout file={undefined} title={t('drive.office.notFound')}>
        {above}
        <p className="p-4">{t('drive.office.notFoundText')}</p>
      </EditorLayout>
    );
  }
  if (error instanceof ApiError && error.type === '/problems/scan-pending') {
    // Une nouvelle tentative remonte ce composant : l'attente (et ses 60 s) repart de zéro.
    return <ScanWait fileId={fileId} file={file} node={node} retry={retry} />;
  }
  const blocked = scanRefusalText(t, error);
  return (
    <EditorLayout file={file}>
      {above}
      <Notice text={blocked ?? reason ?? problemMessage(t, error)}>
        {blocked !== null ? (
          <BackToFiles file={file} />
        ) : (
          <>
            {reason === null && <Button onClick={retry}>{t('drive.office.retry')}</Button>}
            <DownloadButton
              fileId={fileId}
              macros={file?.macros === true}
              label={t('drive.download')}
            />
          </>
        )}
      </Notice>
    </EditorLayout>
  );
}

/** Bouton d'un message : réduit sur un petit écran, estompé pendant qu'il travaille. */
export const COMPACT = 'tight:px-2 tight:py-1 tight:text-sm aria-disabled:opacity-60';
