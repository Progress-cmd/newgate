// Page d'aperçu d'une image (D-94) : octets lus par `fetch` avec le ticket en en-tête, affichés par une adresse
// `blob:` d'un type de la liste fermée. L'orientation EXIF est appliquée par le navigateur.
import { contentFetch } from './fetch.ts';
import { byId, openPage } from './page.ts';

const TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif']);

export function startImageViewer(win: Window & typeof globalThis): () => void {
  let url: string | undefined;
  const page = openPage(win, {
    title: 'titleImage',
    onClose: () => {
      if (url !== undefined) win.URL.revokeObjectURL(url);
    },
  });
  if (page === null) return () => undefined;
  const { ticket } = page;
  if (ticket === null) return page.close;
  const doc = win.document;

  const actual = byId(doc, 'actual-size');
  actual.addEventListener(
    'click',
    () => {
      const pressed = actual.getAttribute('aria-pressed') !== 'true';
      actual.setAttribute('aria-pressed', String(pressed));
      page.region.classList.toggle('actual', pressed);
    },
    { signal: page.signal },
  );

  const read = contentFetch({
    fetch: (input, init) => win.fetch(input, init),
    onFailure: page.fail,
  });
  async function load(ticket: string, signal: AbortSignal) {
    const response = await read('/d', {
      headers: { Authorization: `Ticket ${ticket}` },
      credentials: 'omit',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return;
    const type = response.headers.get('content-type') ?? '';
    if (!TYPES.has(type)) throw new Error('type hors de la liste');
    const bytes = await response.arrayBuffer();
    if (signal.aborted) return;
    url = win.URL.createObjectURL(new Blob([bytes], { type }));
    const image = doc.createElement('img');
    image.alt = page?.text('alt') ?? '';
    image.addEventListener('load', () => page?.ready(page.text('imageShown')));
    image.addEventListener('error', () => page?.fail('load'));
    image.src = url;
    page?.region.append(image);
  }
  load(ticket, page.signal).catch(() => {
    page.fail('load');
  });
  return page.close;
}

if (document.documentElement.dataset.viewer === 'image') startImageViewer(window);
