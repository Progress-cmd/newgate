import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startPdfViewer } from './pdf.ts';
import { byId, mountPage, press, TICKET } from './test-support.ts';

// pdf.js ne tourne pas sous jsdom : on remplace la bibliothèque et on regarde ce que la page lui passe.
const lib = vi.hoisted(() => {
  const state = {
    params: undefined as Record<string, unknown> | undefined,
    viewerOptions: undefined as Record<string, unknown> | undefined,
    linkOptions: undefined as Record<string, unknown> | undefined,
    task: undefined as unknown as {
      onPassword?: (update: (value: string) => void, reason: number) => void;
      onProgress?: (p: { percent: number }) => void;
      promise: Promise<unknown>;
      resolve: (doc: unknown) => void;
      reject: (error: unknown) => void;
      destroy: ReturnType<typeof vi.fn>;
    },
    viewer: undefined as unknown as { currentScale: number; currentPageNumber: number },
    handlers: new Map<string, ((event: Record<string, unknown>) => void)[]>(),
    links: [] as { url: string; newWindow: boolean }[],
    /** API absente du navigateur : `EventBus.on` ou `getDocument` lève. */
    broken: undefined as 'on' | 'getDocument' | undefined,
  };
  return state;
});

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  version: '9.9.9',
  GlobalWorkerOptions: { workerSrc: '' },
  AnnotationMode: { ENABLE: 1, ENABLE_FORMS: 2 },
  AnnotationEditorType: { DISABLE: -1 },
  PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
  getDocument: (params: Record<string, unknown>) => {
    if (lib.broken === 'getDocument') throw new TypeError('Promise.try is not a function');
    lib.params = params;
    let resolve: (doc: unknown) => void = () => undefined;
    let reject: (error: unknown) => void = () => undefined;
    const promise = new Promise((ok, ko) => ((resolve = ok), (reject = ko)));
    lib.task = { promise, resolve, reject, destroy: vi.fn(() => Promise.resolve()) };
    return lib.task;
  },
}));

vi.mock('pdfjs-dist/legacy/web/pdf_viewer.mjs', () => {
  class EventBus {
    on(name: string, handler: (event: Record<string, unknown>) => void) {
      if (lib.broken === 'on') throw new TypeError('getOrInsertComputed is not a function');
      lib.handlers.set(name, [...(lib.handlers.get(name) ?? []), handler]);
    }
  }
  class PDFLinkService {
    constructor(options: Record<string, unknown>) {
      lib.linkOptions = options;
    }
    setDocument() {}
    setViewer() {}
    addLinkAttributes(link: HTMLAnchorElement, url: string, newWindow: boolean) {
      lib.links.push({ url, newWindow });
      link.href = url;
    }
  }
  class PDFViewer {
    #scale = 1;
    #page = 1;
    currentScaleValue: string | number = '';
    constructor(options: Record<string, unknown>) {
      lib.viewerOptions = options;
      lib.viewer = this;
    }
    get currentScale() {
      return this.#scale;
    }
    set currentScale(value: number) {
      this.#scale = value;
      emit('scalechanging', { scale: value });
    }
    get currentPageNumber() {
      return this.#page;
    }
    set currentPageNumber(value: number) {
      this.#page = value;
      emit('pagechanging', { pageNumber: value });
    }
    setDocument() {}
    update() {}
  }
  return { EventBus, PDFLinkService, PDFViewer, LinkTarget: { BLANK: 2 } };
});
vi.mock('pdfjs-dist/legacy/web/pdf_viewer.css', () => ({}));

function emit(name: string, event: Record<string, unknown> = {}) {
  for (const handler of lib.handlers.get(name) ?? []) handler(event);
}

describe('pdf page', () => {
  let stop: () => void = () => undefined;
  const request = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', request);
    lib.handlers.clear();
    lib.params = undefined;
    lib.links = [];
    lib.broken = undefined;
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  async function loaded(numPages = 12) {
    lib.task.resolve({ numPages });
    await settle();
    emit('pagesinit');
    emit('pagerendered', { pageNumber: 1 });
  }
  function open(hash?: string) {
    const page = mountPage('pdf', hash === undefined ? {} : { hash });
    stop = startPdfViewer(window);
    return page;
  }

  it('gives pdf.js the address without the ticket, the header, and the settings of D-95', () => {
    open();
    expect(lib.params).toMatchObject({
      url: '/d',
      httpHeaders: { Authorization: `Ticket ${TICKET}` },
      withCredentials: false,
      enableXfa: false,
      useWasm: false,
      // AV87 : au-delà, pdf.js ne décode pas l'image (une page A4 à 600 ppp fait 34,8 Mpx).
      maxImageSize: 40_000_000,
      rangeChunkSize: 1024 * 1024,
      cMapUrl: '/assets/pdfjs-9.9.9/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/assets/pdfjs-9.9.9/standard_fonts/',
      iccUrl: '/assets/pdfjs-9.9.9/iccs/',
      wasmUrl: '/assets/pdfjs-9.9.9/decoders-2/',
    });
    expect(String(lib.params?.url)).not.toContain(TICKET);
    expect(lib.viewerOptions).toMatchObject({
      annotationMode: 1,
      annotationEditorMode: -1,
      imageResourcesPath: '/assets/pdfjs-9.9.9/images/',
    });
    expect(lib.viewerOptions?.downloadManager).toBeUndefined();
    // Sans gestionnaire de scripts, `PDFViewer` n'exécute rien du document.
    expect(lib.viewerOptions).not.toHaveProperty('scriptingManager');
    expect(lib.linkOptions).toMatchObject({
      externalLinkTarget: 2,
      externalLinkRel: 'noopener noreferrer',
    });
  });

  it('keeps only http, https and mailto links, in a new tab', () => {
    open();
    const service = lib.viewerOptions?.linkService as {
      addLinkAttributes: (a: HTMLAnchorElement, url: string, newWindow?: boolean) => void;
    };
    for (const url of ['http://a.test/', 'https://a.test/x', 'mailto:a@example.org']) {
      service.addLinkAttributes(document.createElement('a'), url);
    }
    expect(lib.links.map((l) => l.newWindow)).toEqual([true, true, true]);
    for (const url of [
      'ftp://a.test/',
      'tel:1',
      'javascript:alert(1)',
      'data:text/html,x',
      '../d',
    ]) {
      const link = document.createElement('a');
      link.href = 'https://previous.test/';
      service.addLinkAttributes(link, url);
      expect(link.hasAttribute('href'), url).toBe(false);
    }
    expect(lib.links).toHaveLength(3);
  });

  it('says ready after the first page, with the number of pages', async () => {
    const { sent } = open();
    lib.task.onProgress?.({ percent: 40 });
    expect(byId('status').textContent).toBe('Chargement…');
    expect(byId('progress').textContent).toMatch(/^40\s%$/);
    await loaded();
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'ready' }]);
    expect(byId('status').textContent).toBe('PDF affiché, 12 pages');
    expect(byId('controls').hidden).toBe(false);
    expect(byId('page-total').textContent).toBe('sur 12');
    // Le reste se charge en arrière-plan : plus de pourcentage sur le document affiché.
    lib.task.onProgress?.({ percent: 100 });
    expect(byId('progress').textContent).toBe('');
    emit('pagerendered', { pageNumber: 2 });
    expect(sent()).toHaveLength(1);
  });

  it('zooms by 1.25 between 25 % and 400 %, and returns to fitted', async () => {
    open();
    await loaded();
    byId('zoom-in').click();
    expect(lib.viewer.currentScale).toBe(1.25);
    expect(byId('zoom-level').textContent).toMatch(/^125\s%$/);
    for (let i = 0; i < 20; i += 1) byId('zoom-in').click();
    expect(lib.viewer.currentScale).toBe(4);
    expect(byId('zoom-in').getAttribute('aria-disabled')).toBe('true');
    for (let i = 0; i < 20; i += 1) byId('zoom-out').click();
    expect(lib.viewer.currentScale).toBe(0.25);
    expect(byId('zoom-out').getAttribute('aria-disabled')).toBe('true');
    const actual = byId('actual-size');
    const scaleValue = () =>
      (lib.viewer as unknown as { currentScaleValue: string }).currentScaleValue;
    actual.click();
    expect([actual.getAttribute('aria-pressed'), scaleValue()]).toEqual(['true', 'page-actual']);
    actual.click();
    expect([actual.getAttribute('aria-pressed'), scaleValue()]).toEqual(['false', 'auto']);
  });

  it('announces the zoom after − and + only, never on a change of size', async () => {
    open();
    await loaded();
    const said = () => byId('status').textContent;
    emit('scalechanging', { scale: 0.8 });
    window.dispatchEvent(new Event('resize'));
    expect(said()).toBe('PDF affiché, 12 pages');
    byId('zoom-in').click();
    expect(said()).toMatch(/^125\s%$/);
    byId('zoom-out').click();
    expect(said()).toMatch(/^100\s%$/);
    emit('scalechanging', { scale: 2 });
    expect(said()).toMatch(/^100\s%$/);
    expect(byId('zoom-level').textContent).toMatch(/^200\s%$/);
  });

  it('takes the text layers of pdf.js out of the Tab order', async () => {
    open();
    await loaded();
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    layer.tabIndex = 0;
    byId('viewer').append(layer);
    emit('textlayerrendered', { pageNumber: 1 });
    expect(layer.getAttribute('tabindex')).toBe('-1');
  });

  it('follows the current page, and goes to a typed page on Enter, within bounds', async () => {
    const { sent } = open();
    await loaded();
    const field = byId('page-number') as HTMLInputElement;
    emit('pagechanging', { pageNumber: 3 });
    expect(field.value).toBe('3');
    field.value = '99';
    press('Enter', {}, field);
    expect(lib.viewer.currentPageNumber).toBe(12);
    field.value = 'abc';
    press('Enter', {}, field);
    expect(field.value).toBe('12');
    field.value = '5';
    field.dispatchEvent(new Event('blur'));
    expect(field.value).toBe('12');
    // Échap efface d'abord la saisie, puis ferme.
    field.value = '5';
    press('Escape', {}, field);
    expect(field.value).toBe('12');
    press('Escape', {}, field);
    expect(sent().map((m) => m.type)).toEqual(['ready', 'page', 'page', 'close']);
  });

  it('asks for the password in the page, without any form', async () => {
    const { sent } = open();
    const update = vi.fn();
    lib.task.onPassword?.(update, 1);
    const field = byId('password') as HTMLInputElement;
    expect(byId('password-panel').hidden).toBe(false);
    expect(field.type).toBe('password');
    expect(field.getAttribute('autocomplete')).toBe('off');
    expect(document.querySelector('form')).toBeNull();
    field.value = 'faux';
    press('Enter', {}, field);
    expect(update).toHaveBeenCalledWith('faux');
    lib.task.onPassword?.(update, 2);
    expect(byId('password-error').hidden).toBe(false);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe('password-error');
    expect(document.activeElement).toBe(field);
    field.value = 'juste';
    byId('unlock').click();
    expect(update).toHaveBeenLastCalledWith('juste');
    await loaded(1);
    expect(byId('password-panel').hidden).toBe(true);
    expect(field.value).toBe('');
    expect(sent()).toEqual([
      { source: 'newgate-viewer', type: 'error', code: 'password' },
      { source: 'newgate-viewer', type: 'ready' },
    ]);
    expect(byId('status').textContent).toBe('PDF affiché, 1 page');
  });

  it('focuses the password field without scrolling when the frame gets the focus', () => {
    open();
    lib.task.onPassword?.(vi.fn(), 1);
    const focus = vi.spyOn(byId('password'), 'focus');
    window.dispatchEvent(new Event('focus'));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it.each([
    [{ name: 'ResponseException', status: 404 }, 'expired'],
    [{ name: 'ResponseException', status: 500 }, 'load'],
    [{ name: 'InvalidPDFException' }, 'load'],
  ])('reports a failed opening (%o) once as %s', async (error, code) => {
    const { sent } = open();
    lib.task.reject(error);
    await settle();
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code }]);
    expect(byId('failure').hidden).toBe(code === 'expired');
  });

  it('retries 429 through the fetch that pdf.js calls, ranges included, header intact', async () => {
    const answers = [
      new Response(null, { status: 429, headers: { 'retry-after': '1' } }),
      new Response(null, { status: 206 }),
    ];
    request.mockImplementation(() => Promise.resolve(answers.shift() as Response));
    const { sent } = open();
    const headers = { Authorization: `Ticket ${TICKET}`, Range: 'bytes=0-1048575' };
    const response = await window.fetch('/d', { headers });
    expect(response.status).toBe(206);
    expect(request.mock.calls.map(([url, init]) => [url, init?.headers])).toEqual([
      ['/d', headers],
      ['/d', headers],
    ]);
    expect(sent()).toEqual([]);
    stop();
    expect(window).toHaveProperty('fetch', request);
  });

  it('reports a range that fails after display, and keeps what is shown', async () => {
    request.mockImplementation(() => Promise.resolve(new Response(null, { status: 500 })));
    const { sent } = open();
    await loaded();
    await window.fetch('/d');
    expect(sent().map((m) => m.code ?? m.type)).toEqual(['ready', 'load']);
    expect(byId('failure').hidden).toBe(true);
  });

  it('reports a page that does not render', async () => {
    const { sent } = open();
    lib.task.resolve({ numPages: 2 });
    await settle();
    emit('pagerendered', { pageNumber: 1, error: new Error('mémoire') });
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
  });

  const failedToLoad = [{ source: 'newgate-viewer', type: 'error', code: 'load' }];

  it.each(['on', 'getDocument'] as const)(
    'says load when pdf.js cannot start (%s throws), and gives fetch back',
    (broken) => {
      lib.broken = broken;
      const { sent } = open();
      expect(sent()).toEqual(failedToLoad);
      expect(byId('failure').hidden).toBe(false);
      expect(byId('status').textContent).toBe('');
      stop();
      expect(window).toHaveProperty('fetch', request);
    },
  );

  // Script en cache, feuille de style encore en route (WebKit) : pdf.js refuse une zone pas encore mise en page.
  it('starts pdf.js only once the page and its styles have loaded', () => {
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    const { sent } = open();
    expect(lib.params).toBeUndefined();
    window.dispatchEvent(new Event('load'));
    expect(lib.params).toBeDefined();
    expect(sent()).toEqual([]);
    state.mockRestore();
  });

  it('never starts pdf.js in a page closed before it has loaded', () => {
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('interactive');
    open();
    stop();
    window.dispatchEvent(new Event('load'));
    expect(lib.params).toBeUndefined();
    state.mockRestore();
  });

  const thrown = () =>
    new ErrorEvent('error', { error: new TypeError('Math.sumPrecise is not a function') });

  it.each([
    ['error', thrown],
    ['unhandledrejection', () => new Event('unhandledrejection')],
  ])('says load on an %s before the first page', (_name, event) => {
    const { sent } = open();
    window.dispatchEvent(event());
    window.dispatchEvent(event());
    expect(sent()).toEqual(failedToLoad);
    expect(byId('failure').hidden).toBe(false);
  });

  it('ignores a browser warning that carries no exception', () => {
    const { sent } = open();
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop' }));
    expect(sent()).toEqual([]);
  });

  it('says nothing of a later error once the document is shown', async () => {
    const { sent } = open();
    await loaded();
    window.dispatchEvent(thrown());
    window.dispatchEvent(new Event('unhandledrejection'));
    expect(sent().map((m) => m.type)).toEqual(['ready']);
  });

  // pdf.js retire sans bruit une image au-delà de `maxImageSize` : son avertissement est le seul signal.
  describe('an image that is not drawn', () => {
    const REMOVED = 'Warning: Image exceeded maximum allowed size and was removed.';
    const notice = () => byId('image-removed');
    const said = () => byId('status').textContent;
    const TEXT = 'Une image n’est pas affichée. Téléchargez le fichier pour la voir.';

    it('is said on the page, once per document, and announced with the display', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      open();
      expect(notice().hidden).toBe(true);
      console.warn(REMOVED);
      expect(notice().hidden).toBe(false);
      expect(byId('image-removed-text').textContent).toBe(TEXT);
      await loaded();
      expect(said()).toBe(`PDF affiché, 12 pages. ${TEXT}`);
      byId('zoom-in').click();
      console.warn(REMOVED);
      expect(said()).toMatch(/^125\s%$/);
      // L'avertissement de pdf.js reste dans la console.
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it('is announced when found after the display, on a later page', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      open();
      await loaded();
      console.warn(REMOVED);
      expect(said()).toBe(TEXT);
      expect(notice().hidden).toBe(false);
    });

    it('can be hidden, gives the focus back to the document, and never comes back', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { sent } = open();
      await loaded();
      console.warn(REMOVED);
      const hide = byId('image-removed-hide');
      expect(hide.textContent).toBe('Masquer');
      hide.focus();
      hide.click();
      expect(notice().hidden).toBe(true);
      expect(document.activeElement).toBe(byId('container'));
      console.warn(REMOVED);
      expect(notice().hidden).toBe(true);
      expect(sent().map((m) => m.type)).toEqual(['ready']);
    });

    it('speaks English, ignores the other warnings, and gives console.warn back on close', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      open(`#t=${TICKET}&lang=en`);
      console.warn('Warning: Indexing all PDF objects');
      console.warn(new Error('autre'));
      expect(notice().hidden).toBe(true);
      expect(warn).toHaveBeenCalledTimes(2);
      console.warn(REMOVED);
      expect(byId('image-removed-text').textContent).toBe(
        'An image is not shown. Download the file to see it.',
      );
      expect(byId('image-removed-hide').textContent).toBe('Hide');
      window.dispatchEvent(new Event('pagehide'));
      expect(console.warn).toBe(warn);
    });

    it.each([
      // Flux que le contrôle au décodeur ne sait pas lire (../decoders/guard.ts).
      'Warning: Image could not be checked and was not decoded.',
      'Warning: Unable to decode image "img_p0_1": "JpxError: Unknown error".',
      'Warning: Unable to decode inline image: "JpegError: SOI not found".',
    ])('is said too for %s', async (warning) => {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      open();
      await loaded();
      console.warn(warning);
      expect(notice().hidden).toBe(false);
      expect(said()).toBe(TEXT);
    });

    // Une montée de version de pdf.js qui change ce texte rendrait le retrait muet.
    it('matches the warning that the shipped pdf.js writes', () => {
      const build = join(import.meta.dirname, '../../node_modules/pdfjs-dist/legacy/build');
      const worker = readFileSync(join(build, 'pdf.worker.min.mjs'), 'utf8');
      expect(worker).toContain(REMOVED.replace('Warning: ', ''));
      expect(worker).toContain('Unable to decode image "${');
      expect(worker).toContain('Unable to decode inline image: "${');
      expect(worker).toMatch(/console\.warn\(`Warning: \$\{[\w$]+\}`\)/);
    });
  });

  it('destroys the document on close', () => {
    open();
    window.dispatchEvent(new Event('pagehide'));
    expect(lib.task.destroy).toHaveBeenCalled();
  });

  it('opens at the page asked by the app, within the document, and says where the reader is', async () => {
    const { postMessage } = open(`#t=${TICKET}&page=9`);
    await loaded(12);
    expect(lib.viewer.currentPageNumber).toBe(9);
    lib.viewer.currentPageNumber = 10;
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'page', page: 10 }),
      expect.anything(),
    );
    stop();
    open(`#t=${TICKET}&page=9`);
    await loaded(3);
    expect(lib.viewer.currentPageNumber).toBe(3);
  });
});
