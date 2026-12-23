import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startImageViewer } from './image.ts';
import { byId, mountPage, press, TICKET } from './test-support.ts';

const image = (type = 'image/png', status = 200) =>
  new Response(status === 200 ? new Uint8Array([1, 2, 3]) : null, {
    status,
    headers: { 'content-type': type },
  });

describe('image page', () => {
  let stop: () => void = () => undefined;
  const request = vi.fn<typeof fetch>();
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:null/1');
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', request);
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    request.mockImplementation(() => Promise.resolve(image()));
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  const img = () => document.querySelector('img');
  async function shown() {
    await vi.waitFor(() => {
      expect(img()?.getAttribute('src')).toBe('blob:null/1');
    });
    img()?.dispatchEvent(new Event('load'));
  }

  it('reads /d with the ticket in the header only, without cookie', async () => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    expect(request.mock.calls).toHaveLength(1);
    const [url, init] = request.mock.calls[0] ?? [];
    expect(url).toBe('/d');
    expect(init).toMatchObject({
      headers: { Authorization: `Ticket ${TICKET}` },
      credentials: 'omit',
      cache: 'no-store',
    });
    expect(location.href).not.toContain(TICKET);
    expect(document.body.innerHTML).not.toContain(TICKET);
  });

  it('shows the blob with the type of the closed list, says ready, revokes it on close', async () => {
    const { sent } = mountPage('image');
    stop = startImageViewer(window);
    await shown();
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe('image/png');
    expect(img()?.alt).toBe("Aperçu de l'image");
    expect(byId('status').textContent).toBe('Image affichée');
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'ready' }]);
    expect(document.documentElement.lang).toBe('fr');
    expect(document.title).toBe("Aperçu d'image");
    expect(byId('container').getAttribute('aria-label')).toBe('Image');
    window.dispatchEvent(new Event('pagehide'));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:null/1');
  });

  it('says load on an asynchronous error before the image is shown', () => {
    request.mockImplementation(() => new Promise<Response>(() => undefined));
    const { sent } = mountPage('image');
    stop = startImageViewer(window);
    window.dispatchEvent(new Event('unhandledrejection'));
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
  });

  it('toggles between fitted and actual size', async () => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    const button = byId('actual-size');
    expect(button.getAttribute('aria-pressed')).toBe('false');
    button.click();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(byId('container').classList.contains('actual')).toBe(true);
    button.click();
    expect(byId('container').classList.contains('actual')).toBe(false);
  });

  /** jsdom ne mesure rien : la taille de l'image et celle de la zone sont données. */
  function sizes(natural: [number, number], area: [number, number]) {
    const define = (target: object, name: string, value: number) => {
      Object.defineProperty(target, name, { configurable: true, get: () => value });
    };
    const element = img() as HTMLImageElement;
    define(element, 'naturalWidth', natural[0]);
    define(element, 'naturalHeight', natural[1]);
    define(byId('container'), 'clientWidth', area[0]);
    define(byId('container'), 'clientHeight', area[1]);
    window.dispatchEvent(new Event('resize'));
  }
  const zoomable = () => byId('container').classList.contains('zoomable');

  it('has no toolbar: a lone button after the image, reached by Tab', () => {
    mountPage('image');
    const button = byId('actual-size');
    expect(document.querySelector('.controls, [role="group"]')).toBeNull();
    expect(byId('controls').classList.contains('floating')).toBe(true);
    expect(button.hidden).toBe(true);
    expect(button.getAttribute('tabindex')).toBeNull();
    expect(
      byId('container').compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    ['wider', [801, 100]],
    ['taller', [100, 601]],
  ] as const)('offers « Taille réelle » for an image %s than the area', async (_name, natural) => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    sizes([...natural], [800, 600]);
    expect(byId('actual-size').hidden).toBe(false);
    expect(byId('actual-size').textContent).toBe('Taille réelle');
    expect(zoomable()).toBe(true);
  });

  it('measures on display, and again when the frame changes size', async () => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    sizes([800, 600], [800, 600]);
    expect(byId('actual-size').hidden).toBe(true);
    expect(zoomable()).toBe(false);
    sizes([800, 600], [320, 600]);
    expect(byId('actual-size').hidden).toBe(false);
    byId('actual-size').focus();
    sizes([800, 600], [1000, 700]);
    expect(byId('actual-size').hidden).toBe(true);
    // Le bouton parti avec le focus : il revient à l'image.
    expect(document.activeElement).toBe(byId('container'));
  });

  it('keeps the button while actual size is on, and drops it once released', async () => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    sizes([900, 900], [800, 600]);
    const button = byId('actual-size');
    button.focus();
    button.click();
    sizes([900, 900], [1000, 1000]);
    expect(button.hidden).toBe(false);
    button.click();
    expect(button.hidden).toBe(true);
    expect(document.activeElement).toBe(byId('container'));
  });

  it.each(['image/svg+xml', 'text/html', 'application/pdf', ''])(
    'refuses the type %j: no blob, error load',
    async (type) => {
      request.mockImplementation(() => Promise.resolve(image(type)));
      const { sent } = mountPage('image');
      stop = startImageViewer(window);
      await vi.waitFor(() => {
        expect(sent()).toHaveLength(1);
      });
      expect(sent()[0]).toMatchObject({ type: 'error', code: 'load' });
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(byId('failure').textContent).toBe("Impossible d'afficher ce fichier.");
      expect(byId('failure').hidden).toBe(false);
    },
  );

  it('says expired on 404, and shows nothing', async () => {
    request.mockImplementation(() => Promise.resolve(image('', 404)));
    const { sent } = mountPage('image');
    stop = startImageViewer(window);
    await vi.waitFor(() => {
      expect(sent()).toHaveLength(1);
    });
    expect(sent()[0]).toMatchObject({ type: 'error', code: 'expired' });
    expect(byId('failure').hidden).toBe(true);
    expect(byId('status').textContent).toBe('');
  });

  it('says load when the image does not decode', async () => {
    const { sent } = mountPage('image');
    stop = startImageViewer(window);
    await vi.waitFor(() => {
      expect(img()?.getAttribute('src')).toBe('blob:null/1');
    });
    img()?.dispatchEvent(new Event('error'));
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
  });

  it('asks nothing with a malformed ticket', () => {
    const { sent } = mountPage('image', { hash: '#t=nope' });
    stop = startImageViewer(window);
    expect(request).not.toHaveBeenCalled();
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
  });

  it('does nothing outside a frame, but still removes the ticket', () => {
    const { postMessage } = mountPage('image', { framed: false, hash: `#t=${TICKET}&lang=en` });
    stop = startImageViewer(window);
    press('Escape');
    expect(request).not.toHaveBeenCalled();
    expect(postMessage).not.toHaveBeenCalled();
    expect(location.hash).toBe('');
    expect(byId('failure').textContent).toBe('This page only opens from Files.');
  });

  it('sends prev, next and close from the keyboard', async () => {
    const { sent } = mountPage('image');
    stop = startImageViewer(window);
    await shown();
    press('ArrowRight');
    press('Escape');
    expect(sent().map((m) => m.type)).toEqual(['ready', 'next', 'close']);
  });

  it('gives the focus to the scroll region when the frame gets it', async () => {
    mountPage('image');
    stop = startImageViewer(window);
    await shown();
    const focus = vi.spyOn(byId('container'), 'focus');
    window.dispatchEvent(new Event('focus'));
    expect(document.activeElement).toBe(byId('container'));
    // Sans défilement : sinon la fenêtre de l'appli bouge sous le doigt, entre l'appui et le relâchement.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });
});
