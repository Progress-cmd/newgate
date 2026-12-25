// Page d'aperçu d'un PDF (D-95) : pdf.js, sans scripts, sans XFA, sans WebAssembly, liens http, https et mailto
// seulement. Les plages sont demandées par pdf.js avec le ticket en en-tête ; le mot de passe est demandé ici et
// n'est ni conservé ni transmis.
import {
  AnnotationEditorType,
  AnnotationMode,
  getDocument,
  GlobalWorkerOptions,
  PasswordResponses,
  version,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
// Après `pdfjs-dist`, dont il lit `globalThis.pdfjsLib`.
import {
  EventBus,
  LinkTarget,
  PDFLinkService,
  PDFViewer,
} from 'pdfjs-dist/legacy/web/pdf_viewer.mjs';
import 'pdfjs-dist/legacy/web/pdf_viewer.css';
import { contentFetch } from './fetch.ts';
import type { Zoom } from './keys.ts';
import { byId, openPage, type Page } from './page.ts';

const RANGE_BYTES = 1024 * 1024;
const ZOOM_STEP = 1.25;
const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/**
 * AV87 : sans worker, pdf.js décode sur le fil principal, et un JPEG 2000 démesuré gelait jusqu'à l'appli. Au-delà
 * de ce nombre de pixels (`/Width` × `/Height` de l'image), elle n'est pas décodée. Une page A4 numérisée à
 * 600 ppp en fait 34,8 millions. pdf.js ne regarde que le dictionnaire, jamais un masque : la taille du flux
 * JPEG 2000 ou JBIG2 se juge au décodeur (../decoders/guard.ts).
 */
const MAX_IMAGE_PIXELS = 40_000_000;
/**
 * Ce que pdf.js écrit quand il retire une telle image : il n'a pas d'événement pour le dire, et sans worker
 * l'avertissement est émis dans cette page. Un test compare ce texte au build livré.
 */
const IMAGE_REMOVED = 'Warning: Image exceeded maximum allowed size and was removed.';
/**
 * Toute image qui ne sort pas se dit : refus pour sa taille (pdf.js ou ../decoders/guard.ts), flux que ce
 * contrôle ne sait pas lire, échec du décodage par pdf.js. Un test casse si ces textes changent.
 */
const isImageLost = (warning: unknown) =>
  warning === IMAGE_REMOVED ||
  warning === 'Warning: Image could not be checked and was not decoded.' ||
  (typeof warning === 'string' && /^Warning: Unable to decode (inline )?image\b/.test(warning));

/** Liens du document : absolus et de la liste, dans un nouvel onglet ; les autres ne mènent nulle part. */
class SafeLinkService extends PDFLinkService {
  override addLinkAttributes(link: HTMLAnchorElement, url: string): void {
    if (URL.canParse(url) && LINK_PROTOCOLS.has(new URL(url).protocol)) {
      super.addLinkAttributes(link, url, true);
      return;
    }
    link.removeAttribute('href');
    link.removeAttribute('title');
    link.onclick = () => false;
  }
}

export function startPdfViewer(win: Window & typeof globalThis): () => void {
  // Branchés une fois le document demandé : une page au ticket mal formé n'a rien à zoomer ni à défaire.
  const hooks: Hooks = {
    escape: () => false,
    zoom: () => undefined,
    cleanup: () => undefined,
  };
  const page = openPage(win, {
    title: 'titlePdf',
    onEscape: () => hooks.escape(),
    zoom: (kind) => {
      hooks.zoom(kind);
    },
    onClose: () => {
      hooks.cleanup();
    },
  });
  if (page === null) return () => undefined;
  if (page.ticket === null) return page.close;

  const { ticket } = page;
  const start = () => {
    // Une API absente du navigateur fait lever pdf.js dès son démarrage : la page le dit au lieu de rester muette.
    try {
      showDocument(win, page, ticket, hooks);
    } catch {
      page.fail('load');
    }
  };
  // pdf.js exige une zone déjà mise en page. Les styles n'arrêtent pas un script de module : sorti du cache, il
  // peut les devancer (constaté sur WebKit). `load` les attend, et part aussi quand l'un d'eux échoue.
  if (win.document.readyState === 'complete') start();
  else win.addEventListener('load', start, { once: true, signal: page.signal });
  return page.close;
}

interface Hooks {
  escape: () => boolean;
  zoom: (kind: Zoom) => void;
  cleanup: () => void;
}

function showDocument(win: Window & typeof globalThis, page: Page, ticket: string, hooks: Hooks) {
  const doc = win.document;
  const field = byId(doc, 'page-number') as HTMLInputElement;
  const panel = byId(doc, 'password-panel');
  const password = byId(doc, 'password') as HTMLInputElement;
  const passwordError = byId(doc, 'password-error');
  const actual = byId(doc, 'actual-size');
  const zoomIn = byId(doc, 'zoom-in');
  const zoomOut = byId(doc, 'zoom-out');
  const level = byId(doc, 'zoom-level');
  const progress = byId(doc, 'progress');
  const percent = new Intl.NumberFormat(page.lang, { style: 'percent', maximumFractionDigits: 0 });
  const { signal } = page;
  const listen = (target: EventTarget, type: string, listener: (event: Event) => void) => {
    target.addEventListener(type, listener, { signal });
  };

  const eventBus = new EventBus();
  const linkService = new SafeLinkService({
    eventBus,
    externalLinkTarget: LinkTarget.BLANK,
    externalLinkRel: 'noopener noreferrer',
  });
  const assets = `${import.meta.env.BASE_URL}assets/pdfjs-${version}/`;
  // Aucun script du document ne s'exécute : `PDFViewer` n'en lance qu'avec un `scriptingManager`, qui n'est ni
  // passé ni livré (pas de `pdf.sandbox`), et pdf.js n'évalue plus de code (l'option `isEvalSupported` a
  // disparu), ce que la CSP interdirait (pas de `unsafe-eval`).
  // `abortSignal`, lu par `PDFViewer`, manque à ses types.
  const options: ConstructorParameters<typeof PDFViewer>[0] & { abortSignal: AbortSignal } = {
    container: page.region as HTMLDivElement,
    viewer: byId(doc, 'viewer') as HTMLDivElement,
    eventBus,
    linkService,
    // Formulaires dessinés, non interactifs ; aucune édition d'annotations.
    annotationMode: AnnotationMode.ENABLE,
    annotationEditorMode: AnnotationEditorType.DISABLE,
    imageResourcesPath: `${assets}images/`,
    abortSignal: signal,
  };
  const viewer = new PDFViewer(options);
  linkService.setViewer(viewer);

  /** « Taille réelle » enfoncé : 100 %. Relâché : ajusté. */
  const setActual = (pressed: boolean) => {
    actual.setAttribute('aria-pressed', String(pressed));
    viewer.currentScaleValue = pressed ? 'page-actual' : 'auto';
  };
  const zoom = (kind: Zoom) => {
    if (kind === 'fit') {
      setActual(false);
      return;
    }
    const factor = kind === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP;
    const current = viewer.currentScale;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current * factor));
    // Borne atteinte, ou ajustement déjà au-delà : la demande ne doit pas aller dans l'autre sens.
    if (kind === 'in' ? next <= current : next >= current) return;
    actual.setAttribute('aria-pressed', 'false');
    viewer.currentScale = next;
    // Dit à la demande seulement : un redimensionnement change aussi l'échelle, sans qu'on l'ait demandé.
    page.announce(percent.format(next));
  };
  hooks.zoom = zoom;
  listen(zoomIn, 'click', () => {
    zoom('in');
  });
  listen(zoomOut, 'click', () => {
    zoom('out');
  });
  listen(actual, 'click', () => {
    setActual(actual.getAttribute('aria-pressed') !== 'true');
  });
  eventBus.on('scalechanging', ({ scale }: { scale: number }) => {
    level.textContent = percent.format(scale);
    zoomIn.setAttribute('aria-disabled', String(scale >= MAX_SCALE));
    zoomOut.setAttribute('aria-disabled', String(scale <= MIN_SCALE));
  });
  listen(win, 'resize', () => {
    const value = viewer.currentScaleValue;
    if (value === 'auto') viewer.currentScaleValue = value;
    viewer.update();
  });

  // Page courante : suit le défilement ; Entrée l'applique, le reste la rétablit.
  let current = 1;
  let total = 0;
  const restore = () => {
    field.value = String(current);
  };
  eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
    current = pageNumber;
    restore();
    // L'appli y revient si la page doit être rouverte.
    page.send('page', pageNumber);
  });
  listen(field, 'keydown', (event) => {
    if ((event as KeyboardEvent).key !== 'Enter') return;
    const asked = Number(field.value.trim() === '' ? Number.NaN : field.value);
    if (Number.isInteger(asked)) {
      current = Math.min(total, Math.max(1, asked));
      viewer.currentPageNumber = current;
    }
    restore();
  });
  listen(field, 'blur', restore);
  hooks.escape = () => {
    if (doc.activeElement === password || (!panel.hidden && password.value !== '')) {
      const typed = password.value !== '';
      password.value = '';
      return typed;
    }
    const edited = field.value !== String(current);
    restore();
    return edited;
  };

  // Une image absente se dit, une seule fois par document.
  const notice = byId(doc, 'image-removed');
  let removed = false;
  let shown = false;
  const { warn } = win.console;
  win.console.warn = (...args: unknown[]) => {
    warn.apply(win.console, args);
    if (removed || !isImageLost(args[0])) return;
    removed = true;
    notice.hidden = false;
    // Avant l'affichage, l'annonce part avec lui.
    if (shown) page.announce(page.text('imageRemoved'));
  };
  listen(byId(doc, 'image-removed-hide'), 'click', () => {
    notice.hidden = true;
    page.region.focus({ preventScroll: true });
  });

  eventBus.on('pagerendered', ({ error }: { error?: unknown }) => {
    if (error !== undefined && error !== null) {
      page.fail('load');
      return;
    }
    shown = true;
    const announcement = page.text(total === 1 ? 'pdfShownOne' : 'pdfShownMany', total);
    page.ready(removed ? `${announcement}. ${page.text('imageRemoved')}` : announcement);
  });
  // pdf.js rend ses couches de texte tabulables, sans nom : la zone de défilement suffit au clavier.
  eventBus.on('textlayerrendered', () => {
    for (const layer of page.region.querySelectorAll<HTMLElement>('.textLayer'))
      layer.tabIndex = -1;
  });
  eventBus.on('pagesinit', () => {
    setActual(false);
    if (page.start > 1) viewer.currentPageNumber = Math.min(page.start, total);
  });

  // Rendu tel quel à la fermeture : `win.fetch` n'est jamais appelé détaché.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const native = win.fetch;
  // pdf.js lit par `fetch`, sur le fil principal (origine opaque : pas de worker).
  win.fetch = contentFetch({ fetch: native, onFailure: page.fail });
  const restoreGlobals = () => {
    win.fetch = native;
    win.console.warn = warn;
  };
  hooks.cleanup = restoreGlobals;
  GlobalWorkerOptions.workerSrc = `${assets}pdf.worker.min.mjs`;
  const params = {
    url: '/d',
    httpHeaders: { Authorization: `Ticket ${ticket}` },
    withCredentials: false,
    rangeChunkSize: RANGE_BYTES,
    maxImageSize: MAX_IMAGE_PIXELS,
    enableXfa: false,
    useWasm: false,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    iccUrl: `${assets}iccs/`,
    // Les décodeurs derrière leur contrôle de taille (vite.viewer.config.ts, AV87).
    wasmUrl: `${assets}decoders-2/`,
  };
  const task = getDocument(params);
  hooks.cleanup = () => {
    restoreGlobals();
    void task.destroy();
  };

  task.onProgress = ({ percent: done }: { percent: number }) => {
    if (Number.isFinite(done)) progress.textContent = percent.format(done / 100);
  };

  let submit: ((value: string) => void) | undefined;
  // Sans défilement, comme la zone de contenu (page.ts) : un clic en cours ne doit pas se perdre.
  const focusPassword = () => {
    if (!panel.hidden) password.focus({ preventScroll: true });
  };
  const unlock = () => {
    if (password.value !== '') submit?.(password.value);
  };
  listen(byId(doc, 'unlock'), 'click', unlock);
  listen(password, 'keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Enter') unlock();
  });
  listen(win, 'focus', focusPassword);
  task.onPassword = (update: (value: string) => void, reason: number) => {
    submit = update;
    const wrong = reason === PasswordResponses.INCORRECT_PASSWORD;
    const first = panel.hidden;
    panel.hidden = false;
    byId(doc, 'loading').hidden = true;
    passwordError.hidden = !wrong;
    password.setAttribute('aria-invalid', String(wrong));
    if (wrong) {
      password.setAttribute('aria-describedby', passwordError.id);
      password.focus();
      password.select();
    } else if (doc.hasFocus()) focusPassword();
    if (first) page.send('error', 'password');
  };

  task.promise.then(
    (document) => {
      if (signal.aborted) return;
      total = document.numPages;
      byId(doc, 'page-total').textContent = page.text('ofPages', total);
      if (!panel.hidden) {
        panel.hidden = true;
        password.value = '';
        byId(doc, 'loading').hidden = false;
        page.region.focus();
      }
      // pdf.js charge le reste en arrière-plan et le dit encore : le document est là, on ne l'affiche plus.
      task.onProgress = () => undefined;
      progress.textContent = '';
      viewer.setDocument(document);
      linkService.setDocument(document);
      restore();
    },
    (error: unknown) => {
      const { name, status } = error as { name?: string; status?: number };
      panel.hidden = true;
      progress.textContent = '';
      page.fail(name === 'ResponseException' && status === 404 ? 'expired' : 'load');
    },
  );
}

if (document.documentElement.dataset.viewer === 'pdf') startPdfViewer(window);
