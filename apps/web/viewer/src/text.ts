// Page d'aperçu d'un texte (D-127) : octets lus avec le ticket en en-tête, écrits comme texte, jamais comme HTML. Un
// fichier Markdown est mis en forme, son texte brut à un clic.
import { decodeText } from './decode.ts';
import { contentFetch } from './fetch.ts';
import { byId, openPage } from './page.ts';

/** Au-delà, la mise en forme bloquerait la page trop longtemps : le texte brut seul. */
export const MAX_FORMATTED_BYTES = 500_000;

export function startTextViewer(win: Window & typeof globalThis): () => void {
  const page = openPage(win, { title: 'titleText' });
  if (page === null) return () => undefined;
  const { ticket } = page;
  if (ticket === null) return page.close;
  const doc = win.document;
  const plain = byId(doc, 'plain');
  const formatted = byId(doc, 'formatted');
  const raw = byId(doc, 'raw');
  const rawOnly = byId(doc, 'raw-only');

  const showRaw = (shown: boolean) => {
    raw.setAttribute('aria-pressed', String(shown));
    plain.hidden = !shown;
    formatted.hidden = shown;
  };
  raw.addEventListener(
    'click',
    () => {
      showRaw(raw.getAttribute('aria-pressed') !== 'true');
      page.region.scrollTop = 0;
    },
    { signal: page.signal },
  );

  const read = contentFetch({
    fetch: (input, init) => win.fetch(input, init),
    onFailure: page.fail,
  });
  async function format(source: string, bytes: number): Promise<boolean> {
    if (bytes > MAX_FORMATTED_BYTES) return false;
    try {
      const { showMarkdown } = await import('./markdown.tsx');
      return showMarkdown(formatted, source, (key) => page?.text(key) ?? '');
    } catch {
      return false;
    }
  }
  async function load(ticket: string, signal: AbortSignal) {
    const response = await read('/d', {
      headers: { Authorization: `Ticket ${ticket}` },
      credentials: 'omit',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) return;
    if (response.headers.get('content-type') !== 'text/plain')
      throw new Error('type hors de la liste');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const source = decodeText(bytes);
    const empty = source === '';
    const wanted = page?.markdown === true && !empty;
    const done = wanted && (await format(source, bytes.length));
    if (signal.aborted) return;
    plain.textContent = empty ? (page?.text('emptyFile') ?? '') : source;
    raw.hidden = !done;
    rawOnly.hidden = done || !wanted;
    showRaw(!done);
    page?.ready(page.text('textShown'));
    byId(doc, 'controls').hidden = !wanted;
  }
  load(ticket, page.signal).catch(() => {
    page.fail('load');
  });
  return page.close;
}

if (document.documentElement.dataset.viewer === 'text') startTextViewer(window);
