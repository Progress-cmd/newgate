// Page d'aperçu d'un texte (D-127) : octets lus avec le ticket en en-tête, écrits comme texte, jamais comme HTML. Un
// fichier Markdown est mis en forme, son texte brut à un clic.
import { decodeText } from './decode.ts';
import { contentFetch } from './fetch.ts';
import { followText } from './live.ts';
import { MAX_FORMATTED_BYTES } from './markdown-limits.ts';
import { byId, openPage } from './page.ts';

export { MAX_FORMATTED_BYTES };

/** Au-delà, une ligne est écrite par morceaux : d'un seul tenant, le navigateur met des secondes à la disposer. */
const MAX_LINE = 10_000;

/** Le texte tel quel ; ses lignes démesurées (JSON compact, base64) en morceaux posés l'un sous l'autre. */
function write(target: HTMLElement, source: string): void {
  if (!source.split('\n').some((line) => line.length > MAX_LINE)) {
    target.textContent = source;
    return;
  }
  const parts: (string | HTMLElement)[] = [];
  let plain = '';
  for (const line of source.split(/(?<=\n)/)) {
    if (line.length <= MAX_LINE) {
      plain += line;
      continue;
    }
    parts.push(plain);
    plain = line.endsWith('\n') ? '\n' : '';
    const text = line.slice(0, line.length - plain.length);
    for (let at = 0; at < text.length;) {
      const piece = target.ownerDocument.createElement('span');
      piece.className = 'piece';
      let end = Math.min(at + MAX_LINE, text.length);
      // Pas entre les deux moitiés d'un caractère.
      if (/[\ud800-\udbff]/.test(text.charAt(end - 1)) && end < text.length) end += 1;
      piece.textContent = text.slice(at, end);
      parts.push(piece);
      at = end;
    }
  }
  target.replaceChildren(...parts, plain);
}

export function startTextViewer(win: Window & typeof globalThis): () => void {
  const page = openPage(win, { title: 'titleText', canFollow: true });
  if (page === null) return () => undefined;
  if (page.live) {
    followText(win, page);
    return page.close;
  }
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
    write(plain, empty ? (page?.text('emptyFile') ?? '') : source);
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
