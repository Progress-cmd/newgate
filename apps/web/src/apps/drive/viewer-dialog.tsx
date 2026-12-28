// Visionneuse d'images, de PDF et de textes (D-94, D-95, D-127 ; maquettes drive-visionneuse.md). L'appli n'affiche aucun octet du
// fichier : une iframe en origine opaque porte la page de visionneuse de l'origine de contenu, avec un ticket.
import { Alert, Button, Dialog, Icon, Spinner, useAnnounce, useLiveRegion } from '@newgate/ui';
import {
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type DriveNode } from '../../lib/api.ts';
import { contentUrlOn } from '../../lib/content-url.ts';
import { formatBytes } from '../../lib/format.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { isEditableText } from './editable.ts';
import { ChevronIcon, CloseIcon, DownloadIcon } from './icons.tsx';
import { neighbourOf, positionOf, type Refusal, refusalOf } from './previewable.ts';
import { useRefreshDrive } from './queries.ts';
import { InfectedDownloadDialog } from './release-dialog.tsx';
import { ScanMention, scanPresentation } from './scan-status.tsx';
import { startDownload } from './start-download.ts';

/** Origine opaque (D-94) : jamais `allow-same-origin`. */
const SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';
/** Sans « ready » ni « password » passé ce délai, on propose de réessayer. */
const SLOW_AFTER_MS = 20_000;
/** Limites dites à l'utilisateur, arrondies sous celles du serveur (50, 200 et 2 Mio). */
const LIMITS = {
  imageBytes: 50_000_000,
  pdfBytes: 200_000_000,
  textBytes: 2_000_000,
  megapixels: 100,
};
/** Mis en forme par la page de texte, qui ne connaît pas le nom du fichier. */
const MARKDOWN = /\.(md|markdown|mdown|mkd)$/i;

const TITLES: Record<Refusal, string> = {
  format: 'formatTitle',
  'too-large': 'tooLargeTitle',
  disabled: 'unavailableTitle',
  pending: 'pendingTitle',
  infected: 'infectedTitle',
  unscannable: 'unavailableTitle',
  released: 'unavailableTitle',
  'scan-too-large': 'unavailableTitle',
  protected: 'protectedTitle',
};

/** Ce qu'a donné la demande d'aperçu du fichier affiché. */
type Answer =
  | {
      kind: 'frame';
      src: string;
      /** Premier `load` reçu. */
      loaded: boolean;
      /** La page a parlé. */
      answered: boolean;
      slow: boolean;
      /** Une lecture a échoué après l'affichage, ou hors ligne : une partie du fichier peut manquer. */
      lost: boolean;
    }
  | { kind: 'failed' | 'expired' | 'gone' }
  | { kind: 'refused'; reason: string; detail: string | undefined }
  | { kind: 'error'; error: unknown };

export interface NextPage {
  rows: readonly DriveNode[];
  hasNextPage: boolean;
  error: unknown;
}

export interface ViewerDialogProps {
  /** Fichier ouvert au départ : une des lignes. */
  node: DriveNode;
  /** Lignes chargées du dossier, dans l'ordre de la liste. */
  rows: readonly DriveNode[];
  hasNextPage: boolean;
  loadMore: () => Promise<NextPage>;
  /** Ouvre un texte dans l'éditeur. */
  onEdit: (node: DriveNode) => void;
  returnFocusTo: () => HTMLElement | null | undefined;
  onClose: () => void;
}

export function ViewerDialog({
  node: opened,
  rows,
  hasNextPage,
  loadMore,
  onEdit,
  returnFocusTo,
  onClose,
}: ViewerDialogProps) {
  const { t, i18n } = useTranslation();
  const { api, config } = useServices();
  const announceInApp = useAnnounce();
  const { region: liveRegion, announce: say } = useLiveRegion();
  const refresh = useRefreshDrive();
  const online = useOnline();
  const positionId = useId();
  const reasonId = useId();
  const offlineId = useId();

  const [currentId, setCurrentId] = useState(opened.nodeId);
  // Le fichier affiché peut quitter la liste : on garde sa dernière lecture et son dernier rang.
  const [known, setKnown] = useState(() => ({
    node: opened,
    index: rows.findIndex((r) => r.nodeId === opened.nodeId),
  }));
  const index = rows.findIndex((r) => r.nodeId === currentId);
  const listed = rows[index];
  if (listed !== undefined && (listed !== known.node || index !== known.index)) {
    setKnown({ node: listed, index });
  }
  const node = listed ?? known.node;

  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; answer: Answer } | null>(null);
  const [renewed, setRenewed] = useState(false);
  // Un échec et une demande en cours appartiennent à leur fichier, jamais à celui qu'on regarde ensuite.
  const [actionError, setActionError] = useState<{ nodeId: string; error: unknown } | null>(null);
  const [downloading, setDownloading] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState(false);

  // Une réponse par fichier, par statut d'analyse et par essai : toute autre est oubliée.
  const key = `${currentId}:${node.scan?.status ?? ''}:${String(attempt)}`;
  const answer = result?.key === key ? result.answer : null;
  // Hors ligne, un échec ne se garde pas : la demande repartira au retour du réseau.
  const dropped =
    result !== null &&
    (result.key !== key ||
      (!online && ['failed', 'expired', 'error'].includes(result.answer.kind)));
  if (dropped) setResult(null);

  const refused =
    answer?.kind === 'refused'
      ? refusalOf(node.scan, answer.reason, answer.detail)
      : refusalOf(node.scan, null);
  // Un document Office s'ouvrirait dans l'éditeur, sans son mot de passe.
  const refusal =
    refused?.kind === 'format' && node.locked
      ? { ...refused, kind: 'protected' as const }
      : refused;
  const frameShown = answer?.kind === 'frame' && refusal === null;
  const stalled = !online && !frameShown;

  const nameRef = useRef<HTMLElement>(null);
  const downloadRef = useRef<HTMLButtonElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const loadedFrames = useRef(new WeakSet<HTMLIFrameElement>());
  /**
   * Cadres qui ont dit « ready » : leur aperçu n'est plus retiré par un échec de lecture. Noté sur l'élément, lu
   * aussitôt : l'échec peut arriver avant que la fenêtre ait rendu l'état posé par « ready ».
   */
  const shownFrames = useRef(new WeakSet<HTMLIFrameElement>());
  /** Page lue du PDF affiché, pour y revenir après « Réessayer ». */
  const readPage = useRef(1);
  const frameFocusWanted = useRef(false);
  /** Recherche en cours dans les pages suivantes ; l'abandonner, c'est la remettre à nul. */
  const search = useRef<symbol | null>(null);
  const shownId = useRef(currentId);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const heading = () => nameRef.current?.closest('h2') ?? null;

  const patchFrame = (change: Partial<Extract<Answer, { kind: 'frame' }>>) => {
    setResult((previous) =>
      previous?.answer.kind === 'frame'
        ? { key: previous.key, answer: { ...previous.answer, ...change } }
        : previous,
    );
  };

  const request = useEffectEvent((live: () => boolean) => {
    const settle = (next: Answer) => {
      if (live()) setResult({ key, answer: next });
    };
    void api.issueDrivePreview(currentId).then(
      ({ url }) => {
        const safe = contentUrlOn(config.contentOrigin, url);
        const lang = i18n.language.startsWith('fr') ? 'fr' : 'en';
        settle(
          safe === null
            ? { kind: 'failed' }
            : {
                kind: 'frame',
                src: [
                  `${safe}&lang=${lang}`,
                  readPage.current > 1 ? `&page=${String(readPage.current)}` : '',
                  MARKDOWN.test(node.name) ? '&md=1' : '',
                ].join(''),
                loaded: false,
                answered: false,
                slow: false,
                lost: false,
              },
        );
      },
      (error: unknown) => {
        if (!live()) return;
        if (!(error instanceof ApiError)) {
          settle({ kind: 'error', error });
          return;
        }
        if (error.status === 0 && !navigator.onLine) return;
        // Un 422 qui confirme ce que disait la ligne ne la dit pas périmée.
        const confirmed = error.status === 422 && node.preview === null;
        const slug = error.type.replace(/^\/problems\//, '');
        if (error.status === 404) {
          settle({ kind: 'gone' });
        } else if (error.status === 409 || error.status === 422) {
          const reason = error.status === 422 ? (error.reason ?? '') : slug;
          settle(
            refusalOf(node.scan, reason) === null
              ? { kind: 'error', error }
              : { kind: 'refused', reason, detail: error.reason },
          );
        } else {
          settle({ kind: 'error', error });
          return;
        }
        // La liste était périmée.
        if (!confirmed) void refresh();
      },
    );
  });

  // Aucun ticket pour un contenu que son analyse bloque.
  const wanted = online && answer === null && refusalOf(node.scan, null) === null;
  useEffect(() => {
    if (!wanted) return;
    let current = true;
    request(() => current);
    return () => {
      current = false;
    };
  }, [wanted, key]);

  const waiting = frameShown && !answer.answered;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      patchFrame({ slow: true });
    }, SLOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, key]);

  // Un élément retiré qui avait le focus (iframe, « Réessayer ») : retour au titre.
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) {
      heading()?.focus();
    }
  });

  const retry = () => {
    setActionError(null);
    setAttempt((n) => n + 1);
  };

  const showFile = (target: DriveNode, list: readonly DriveNode[], fromPage: boolean) => {
    // La page demandait : le titre garde la place pendant le chargement, puis la nouvelle page la reprend.
    if (fromPage) heading()?.focus();
    frameFocusWanted.current = fromPage;
    shownId.current = target.nodeId;
    readPage.current = 1;
    setCurrentId(target.nodeId);
    setKnown({ node: target, index: list.findIndex((r) => r.nodeId === target.nodeId) });
    setAttempt(0);
    setResult(null);
    setRenewed(false);
    setActionError(null);
    search.current = null;
  };

  const target = (direction: -1 | 1) => neighbourOf(rows, currentId, known.index, direction);

  /** « Suivant » après le dernier chargé : lire les pages jusqu'à un fichier, ou jusqu'au bout. */
  const seek = async (fromPage: boolean) => {
    const from = currentId;
    const mine = Symbol();
    search.current = mine;
    try {
      let more = true;
      while (more) {
        const next = await loadMore();
        if (!mounted.current || search.current !== mine || shownId.current !== from) return;
        if (next.error !== null) {
          setActionError({ nodeId: from, error: next.error });
          return;
        }
        const found = neighbourOf(next.rows, from, known.index, 1);
        if (found !== null) {
          showFile(found, next.rows, fromPage);
          return;
        }
        more = next.hasNextPage;
      }
      say(t('drive.viewer.last'));
    } finally {
      if (search.current === mine) search.current = null;
    }
  };

  const go = (direction: -1 | 1, fromPage: boolean) => {
    if (stalled) return;
    if (search.current !== null) {
      if (direction === 1) return;
      // « Précédent » n'attend pas les pages suivantes.
      search.current = null;
    }
    const found = target(direction);
    if (found !== null) showFile(found, rows, fromPage);
    else if (direction === 1 && hasNextPage) void seek(fromPage);
    else say(t(direction === -1 ? 'drive.viewer.first' : 'drive.viewer.last'));
  };

  const focusFrameFromHeading = () => {
    if (document.activeElement === heading()) frameRef.current?.focus();
    frameFocusWanted.current = false;
  };

  const onMessage = useEffectEvent((event: MessageEvent) => {
    // Origine opaque : « null » ne désigne personne, c'est la source qui identifie l'iframe.
    const source = frameRef.current?.contentWindow;
    if (event.origin !== 'null' || !source || event.source !== source) return;
    const data = event.data as {
      source?: unknown;
      type?: unknown;
      code?: unknown;
      page?: unknown;
    } | null;
    if (data?.source !== 'newgate-viewer') return;
    switch (data.type) {
      case 'ready':
        if (frameRef.current !== null) shownFrames.current.add(frameRef.current);
        patchFrame({ answered: true, slow: false });
        if (frameFocusWanted.current) focusFrameFromHeading();
        break;
      case 'page':
        // Encore le fichier d'avant, le temps que le suivant prenne sa place.
        if (shownId.current !== currentId) break;
        if (Number.isInteger(data.page) && Number(data.page) >= 1 && Number(data.page) < 1e6) {
          readPage.current = Number(data.page);
        }
        break;
      case 'prev':
        go(-1, true);
        break;
      case 'next':
        go(1, true);
        break;
      case 'close':
        onClose();
        break;
      case 'error':
        if (data.code === 'password') {
          patchFrame({ answered: true, slow: false });
          focusFrameFromHeading();
        } else if (data.code !== 'load' && data.code !== 'expired') {
          break;
        } else if (!online || (frameRef.current && shownFrames.current.has(frameRef.current))) {
          patchFrame({ answered: true, slow: false, lost: true });
          // `/d` répond aussi 404 pour une menace détectée depuis : la liste, relue, le dit.
          if (online && data.code === 'expired') void refresh();
        } else if (data.code === 'load') {
          // La page demandée est peut-être celle qui échoue : la suite repart du début.
          readPage.current = 1;
          setResult({ key, answer: { kind: 'failed' } });
        } else {
          if (renewed) setResult({ key, answer: { kind: 'expired' } });
          else {
            setRenewed(true);
            frameFocusWanted.current = document.activeElement === frameRef.current;
            retry();
          }
        }
        break;
    }
  });
  useEffect(() => {
    const listener = (event: MessageEvent) => {
      onMessage(event);
    };
    window.addEventListener('message', listener);
    return () => {
      window.removeEventListener('message', listener);
    };
  }, []);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const { key: pressed } = event;
    if (pressed !== 'ArrowLeft' && pressed !== 'ArrowRight') return;
    if (event.defaultPrevented || event.repeat) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // Seulement les touches de cette fenêtre, pas d'un dialogue ouvert par-dessus.
    const own = nameRef.current?.closest('dialog');
    if (!(event.target instanceof Node) || own?.contains(event.target) !== true) return;
    event.preventDefault();
    const back = (pressed === 'ArrowLeft') !== (document.documentElement.dir === 'rtl');
    go(back ? -1 : 1, false);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      onKey(event);
    };
    window.addEventListener('keydown', listener);
    return () => {
      window.removeEventListener('keydown', listener);
    };
  }, []);

  // La page est partie ailleurs, ou l'a tenté : on ne montre pas ce qu'elle a ouvert.
  const closeForNavigation = () => {
    announceInApp(t('drive.viewer.closedNavigation'));
    onClose();
  };

  // Firefox n'émet pas de second `load` pour une navigation que `frame-src` refuse : la violation la signale.
  const onViolation = useEffectEvent((event: SecurityPolicyViolationEvent) => {
    // Le renouvellement de session (iframe OIDC) la lèverait aussi si `frame-src` n'admettait pas le fournisseur.
    if (event.effectiveDirective === 'frame-src') closeForNavigation();
  });
  useEffect(() => {
    const listener = (event: SecurityPolicyViolationEvent) => {
      onViolation(event);
    };
    document.addEventListener('securitypolicyviolation', listener);
    return () => {
      document.removeEventListener('securitypolicyviolation', listener);
    };
  }, []);

  // Un second `load` : la page est partie ailleurs.
  const onLoad = (event: SyntheticEvent<HTMLIFrameElement>) => {
    const element = event.currentTarget;
    if (loadedFrames.current.has(element)) {
      closeForNavigation();
      return;
    }
    loadedFrames.current.add(element);
    patchFrame({ loaded: true });
  };

  const position = positionOf(rows, currentId);
  const positionText =
    position === null
      ? null
      : t(hasNextPage ? 'drive.viewer.positionMore' : 'drive.viewer.position', position);

  const info = refusal === null ? node.scan : refusal.scan;
  const presentation = scanPresentation(info);
  const whyNot = presentation.download.ok ? null : presentation.download.reason;
  const downloadOff =
    whyNot !== null || answer?.kind === 'gone' || stalled || downloading.has(currentId);

  const download = async () => {
    const nodeId = currentId;
    setDownloading((all) => new Set(all).add(nodeId));
    setActionError(null);
    try {
      const { url } = await api.issueDriveDownload(nodeId);
      startDownload(url);
    } catch (caught) {
      setActionError({ nodeId, error: caught });
      if (caught instanceof ApiError && caught.status === 409) await refresh();
    } finally {
      setDownloading((all) => new Set([...all].filter((other) => other !== nodeId)));
    }
  };

  const refusalTitle = refusal === null ? null : t(`drive.viewer.refusal.${TITLES[refusal.kind]}`);

  // Bandeau au-dessus de l'aperçu, qui reste en place.
  let banner: { text: string; retry: boolean } | null = null;
  if (frameShown) {
    if (!online) banner = { text: t('drive.viewer.offlineShown'), retry: false };
    else if (answer.lost) banner = { text: t('drive.viewer.partial'), retry: true };
    else if (answer.slow) banner = { text: t('drive.viewer.slow'), retry: true };
  }

  // Panne qui remplace l'aperçu.
  let failure: { text: string; retry: boolean } | null = null;
  if (refusal === null) {
    if (stalled) failure = { text: t('drive.viewer.offline'), retry: false };
    else if (answer?.kind === 'failed') failure = { text: t('drive.viewer.failed'), retry: true };
    else if (answer?.kind === 'expired') failure = { text: t('drive.viewer.expired'), retry: true };
    else if (answer?.kind === 'gone') failure = { text: t('drive.viewer.gone'), retry: false };
    else if (answer?.kind === 'error')
      failure = { text: problemMessage(t, answer.error), retry: true };
  }

  // Hors ligne avec un refus déjà connu : le panneau reste, et dit pourquoi les boutons sont grisés.
  const offlineKnown = stalled && refusal !== null ? t('drive.viewer.offlineKnown') : null;

  // Annonces dans la région intérieure : celle de l'application est inerte derrière la fenêtre. Ce qu'elle dit
  // n'est pas en plus un rôle `alert` ou `status`, qui l'annoncerait deux fois.
  const notice = banner?.text ?? failure?.text ?? offlineKnown;
  const status = node.scan?.status;
  const spoken = useRef({
    id: currentId,
    changed: false,
    title: null as string | null,
    notice: null as string | null,
    status,
  });
  useEffect(() => {
    const before = spoken.current;
    const moved = before.id !== currentId;
    const changed = moved || before.changed;
    const named = (rest: string) => t('drive.viewer.shown', { name: node.name, position: rest });
    if (moved) {
      const rest = refusalTitle ?? positionText;
      say(rest === null ? node.name : named(rest));
    } else if (before.status === 'pending' && status === 'clean') {
      say(t('drive.viewer.scanDone'));
    } else {
      // Une seule annonce par changement : un refus et sa précision (hors ligne) se disent ensemble.
      const fresh = [
        refusalTitle !== before.title && refusalTitle !== null
          ? changed
            ? named(refusalTitle)
            : refusalTitle
          : null,
        notice !== before.notice ? notice : null,
      ].filter((text) => text !== null);
      if (fresh.length > 0) say(fresh.join(' '));
    }
    spoken.current = { id: currentId, changed, title: refusalTitle, notice, status };
  }, [currentId, refusalTitle, notice, status, node.name, positionText, say, t]);

  const retryButton = (
    <Button variant="secondary" onClick={retry}>
      {t('drive.viewer.retry')}
    </Button>
  );

  let panel: ReactNode = null;
  if (refusal !== null) {
    panel = (
      <Panel>
        <h3 className="text-lg font-semibold">{refusalTitle}</h3>
        {refusal.kind === 'format' && <p>{t('drive.viewer.refusal.formatText')}</p>}
        {refusal.kind === 'too-large' && (
          <p>
            {t('drive.viewer.refusal.tooLargeText', {
              image: formatBytes(LIMITS.imageBytes, i18n.language),
              pdf: formatBytes(LIMITS.pdfBytes, i18n.language),
              text: formatBytes(LIMITS.textBytes, i18n.language),
              pixels: LIMITS.megapixels,
            })}
          </p>
        )}
        {refusal.kind === 'disabled' && <p>{t('drive.viewer.refusal.disabledText')}</p>}
        {refusal.kind === 'pending' && <p>{t('drive.viewer.refusal.pendingText')}</p>}
        {refusal.kind === 'released' && <p>{t('drive.viewer.refusal.releasedText')}</p>}
        {refusal.kind === 'protected' && (
          <p>
            {t(
              node.locked
                ? 'drive.viewer.refusal.protectedDocumentText'
                : 'drive.viewer.refusal.protectedText',
            )}
          </p>
        )}
        {refusal.kind === 'infected' && <ScanMention scan={refusal.scan} signatureOnly />}
        {['unscannable', 'scan-too-large'].includes(refusal.kind) && (
          <ScanMention scan={refusal.scan} />
        )}
        {whyNot !== null && (
          <p id={reasonId} className="text-muted">
            {t(`drive.scan.reason.${whyNot}`)}
          </p>
        )}
        {offlineKnown !== null && <p id={offlineId}>{offlineKnown}</p>}
        {/* Refus d'un instant : la liste, relue, dit le fichier sain. */}
        {refusal.kind === 'pending' && node.scan?.status !== 'pending' && retryButton}
      </Panel>
    );
  } else if (failure !== null) {
    panel = (
      <Panel>
        {stalled ? (
          <p id={offlineId}>{failure.text}</p>
        ) : (
          <Alert tone="error" live={false}>
            {failure.text}
          </Alert>
        )}
        {failure.retry && retryButton}
      </Panel>
    );
  }

  const opening = panel === null && (answer === null || (frameShown && !answer.loaded));
  const atEnd = (direction: -1 | 1) =>
    target(direction) === null && !(direction === 1 && hasNextPage);
  const navigation = (direction: -1 | 1) => {
    const off = stalled || atEnd(direction);
    return (
      <Button
        variant="secondary"
        className={HEADER_BUTTON}
        aria-disabled={off || undefined}
        aria-describedby={stalled ? offlineId : off && position !== null ? positionId : undefined}
        onClick={() => {
          go(direction, false);
        }}
      >
        <ChevronIcon direction={direction === -1 ? 'left' : 'right'} />
        <span className="max-sm:sr-only">
          {t(direction === -1 ? 'drive.viewer.previous' : 'drive.viewer.next')}
        </span>
      </Button>
    );
  };

  return (
    <>
      <Dialog
        open
        variant="fullscreen"
        title={
          <bdi ref={nameRef} title={node.name}>
            {node.name}
          </bdi>
        }
        subtitle={
          positionText !== null && (
            <p id={positionId} className="text-sm text-muted">
              {positionText}
            </p>
          )
        }
        actions={
          <>
            {navigation(-1)}
            {navigation(1)}
            {isEditableText(node) && (
              <Button
                variant="secondary"
                className={HEADER_BUTTON}
                onClick={() => {
                  onEdit(node);
                }}
              >
                <Icon name="pen" size={18} />
                <span className="max-sm:sr-only">{t('drive.text.edit')}</span>
              </Button>
            )}
            <Button
              ref={downloadRef}
              variant="secondary"
              className={HEADER_BUTTON}
              aria-disabled={downloadOff || undefined}
              aria-describedby={
                [whyNot !== null && refusal !== null ? reasonId : null, stalled ? offlineId : null]
                  .filter((id) => id !== null)
                  .join(' ') || undefined
              }
              onClick={() => {
                if (downloadOff) return;
                if (presentation.confirmDownload) setConfirming(true);
                else void download();
              }}
            >
              <DownloadIcon />
              <span className="max-sm:sr-only">{t('drive.download')}</span>
            </Button>
            <Button variant="secondary" className={HEADER_BUTTON} onClick={onClose}>
              <CloseIcon />
              <span className="max-sm:sr-only">{t('drive.viewer.close')}</span>
            </Button>
          </>
        }
        onClose={onClose}
        returnFocusTo={returnFocusTo}
      >
        {banner !== null && (
          <div className="p-2">
            <Alert tone="info" live={false}>
              <span className="flex flex-wrap items-center justify-between gap-2">
                {banner.text}
                {banner.retry && retryButton}
              </span>
            </Alert>
          </div>
        )}
        {actionError?.nodeId === currentId && (
          <div className="p-2">
            <Alert tone="error">{problemMessage(t, actionError.error)}</Alert>
          </div>
        )}
        {/* La barre de la page et 5 rem de contenu au moins : sur un écran très bas, la fenêtre défile. */}
        <div className="relative flex min-h-48 flex-1 flex-col">
          {panel}
          {frameShown && (
            <iframe
              key={key}
              ref={frameRef}
              src={answer.src}
              sandbox={SANDBOX}
              title={node.name}
              referrerPolicy="no-referrer"
              onLoad={onLoad}
              className="min-h-0 w-full flex-1 border-0"
            />
          )}
          {opening && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <Spinner label={t('drive.viewer.opening')} />
            </div>
          )}
        </div>
        {liveRegion}
      </Dialog>
      {confirming && (
        <InfectedDownloadDialog
          name={node.name}
          signature={info?.signature ?? null}
          returnFocusTo={() => downloadRef.current}
          onConfirm={() => void download()}
          onClose={() => {
            setConfirming(false);
          }}
        />
      )}
    </>
  );
}

/** Cibles de 44 px et icône seule sous 640 px. */
const HEADER_BUTTON = 'max-sm:min-h-11 max-sm:min-w-11 max-sm:px-2';

function Panel({ children }: { children: ReactNode }) {
  return (
    <div className="m-auto flex max-w-[32rem] flex-col items-start gap-3 p-4 [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}
