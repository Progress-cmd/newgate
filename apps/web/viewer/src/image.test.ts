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
    window.dispatchEvent(new Event('focus'));
    expect(document.activeElement).toBe(byId('container'));
  });
});
