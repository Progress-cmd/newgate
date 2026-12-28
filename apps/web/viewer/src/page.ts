// Ce que les pages ont en commun : le fragment, la langue, le refus hors cadre, l'état annoncé et les échecs.
import { bindKeys, type Zoom } from './keys.ts';
import { createMessenger, type Send } from './messages.ts';
import type { Failure } from './fetch.ts';
import { TEXTS, type TextKey } from './texts.ts';
import { readFragment } from './ticket.ts';

export function byId(doc: Document, id: string): HTMLElement {
  const element = doc.getElementById(id);
  if (element === null) throw new Error(`#${id} absent de la page`);
  return element;
}

export interface Page {
  /** Nul : fragment mal formé, l'échec est déjà dit ; les touches restent actives. */
  ticket: string | null;
  /** Page d'un PDF où reprendre la lecture. */
  start: number;
  /** Texte à mettre en forme (D-127). */
  markdown: boolean;
  /** Texte envoyé par l'appli pendant qu'on l'écrit, sans ticket (D-129). */
  live: boolean;
  send: Send;
  text: (key: TextKey, n?: number) => string;
  lang: string;
  /** Interrompu à la fermeture de la page : les écouteurs s'y rattachent. */
  signal: AbortSignal;
  /** Zone de défilement. */
  region: HTMLElement;
  /** Le contenu est affiché : annonce, commandes, message `ready`. Une seule fois. */
  ready: (announcement: string) => void;
  /** Changement d'état à dire aux lecteurs d'écran, une fois le contenu affiché. */
  announce: (text: string) => void;
  /** Un seul échec par page. Ce qui est déjà affiché le reste. */
  fail: (failure: Failure) => void;
  close: () => void;
}

/** Nul hors d'un cadre : la page ne fait alors rien. */
export function openPage(
  win: Window,
  opts: {
    title: TextKey;
    onEscape?: () => boolean;
    zoom?: (zoom: Zoom) => void;
    onClose?: () => void;
    /** Cette page sait suivre un texte en cours d'écriture. */
    canFollow?: boolean;
  },
): Page | null {
  const doc = win.document;
  const { ticket, lang, page: start, markdown, ...fragment } = readFragment(win);
  const live = fragment.live && opts.canFollow === true;
  const text = (key: TextKey, n?: number) =>
    TEXTS[lang][key].replace('{n}', n === undefined ? '' : String(n));
  doc.documentElement.lang = lang;
  doc.documentElement.dir = 'ltr';
  doc.title = text(opts.title);
  for (const element of doc.querySelectorAll<HTMLElement>('[data-text]')) {
    element.textContent = text(element.dataset.text as TextKey);
  }
  for (const element of doc.querySelectorAll<HTMLElement>('[data-label]')) {
    element.setAttribute('aria-label', text(element.dataset.label as TextKey));
  }

  const status = byId(doc, 'status');
  const failure = byId(doc, 'failure');
  const show = (key: TextKey) => {
    status.textContent = '';
    failure.textContent = text(key);
    failure.hidden = false;
  };
  if (win.parent === win) {
    show('outsideFrame');
    return null;
  }

  const send = createMessenger(win);
  const abort = new AbortController();
  const region = byId(doc, 'container');
  let shown = false;
  let failed = false;

  const close = () => {
    if (abort.signal.aborted) return;
    abort.abort();
    opts.onClose?.();
  };
  const fail = (code: Failure) => {
    if (failed || abort.signal.aborted) return;
    failed = true;
    if (!shown) {
      status.textContent = '';
      if (code === 'load') show('failed');
    }
    send('error', code);
  };

  bindKeys(win, {
    // À côté d'un texte qu'on écrit, il n'y a ni fenêtre à fermer ni fichier suivant.
    send: live ? () => undefined : send,
    region,
    signal: abort.signal,
    ...(opts.onEscape === undefined ? {} : { onEscape: opts.onEscape }),
    ...(opts.zoom === undefined ? {} : { zoom: opts.zoom }),
  });
  // Le cadre reçoit le focus : les touches de défilement agissent aussitôt sur le contenu. Sans défilement : le
  // focus arrive au premier appui dans le cadre, et la fenêtre de l'appli, en bougeant, ferait perdre ce clic.
  win.addEventListener(
    'focus',
    () => {
      if (doc.activeElement === null || doc.activeElement === doc.body) {
        region.focus({ preventScroll: true });
      }
    },
    { signal: abort.signal },
  );
  win.addEventListener('pagehide', close, { signal: abort.signal });
  // Jusqu'à l'affichage, une erreur que rien ne rattrape (une API absente d'un navigateur trop ancien, par
  // exemple) laisserait la page sur « Chargement… ». Sans exception, ce n'est qu'un avis du navigateur
  // (`ResizeObserver`), que l'on ignore.
  const failUnlessShown = () => {
    if (!shown) fail('load');
  };
  win.addEventListener(
    'error',
    (event) => {
      if ((event.error ?? null) !== null) failUnlessShown();
    },
    { signal: abort.signal },
  );
  win.addEventListener('unhandledrejection', failUnlessShown, { signal: abort.signal });

  if (ticket === null && !live) fail('load');
  else status.textContent = text('loading');

  return {
    ticket,
    start,
    markdown,
    live,
    send,
    text,
    lang,
    signal: abort.signal,
    region,
    ready: (announcement) => {
      if (shown || failed) return;
      shown = true;
      status.textContent = announcement;
      status.classList.add('visually-hidden');
      byId(doc, 'controls').hidden = false;
      send('ready');
    },
    announce: (message) => {
      if (shown) status.textContent = message;
    },
    fail,
    close,
  };
}
