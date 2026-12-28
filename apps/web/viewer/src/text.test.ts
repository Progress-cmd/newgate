import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byId, mountPage, press, TICKET } from './test-support.ts';
import { MAX_FORMATTED_BYTES, startTextViewer } from './text.ts';

const reply = (text: string, type = 'text/plain') =>
  new Response(text, { status: 200, headers: { 'content-type': type } });
const MARKDOWN = `#t=${TICKET}&lang=fr&md=1`;

describe('text page (D-127)', () => {
  let stop: () => void = () => undefined;
  const request = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', request);
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  async function open(text: string, hash?: string) {
    request.mockImplementation(() => Promise.resolve(reply(text)));
    const { sent } = mountPage('text', hash === undefined ? {} : { hash });
    stop = startTextViewer(window);
    await vi.waitFor(() => {
      expect(sent()).toContainEqual({ source: 'newgate-viewer', type: 'ready' });
    });
    return sent;
  }
  const plain = () => byId('plain');
  const formatted = () => byId('formatted');

  it('shows the text as it is, whatever it contains, without any command', async () => {
    const source = '<script>alert(1)</script>\n# pas un titre\n\tfin';
    await open(source);
    expect(plain().hidden).toBe(false);
    expect(plain().textContent).toBe(source);
    expect(plain().children).toHaveLength(0);
    expect(formatted().hidden).toBe(true);
    expect(byId('controls').hidden).toBe(true);
    expect(byId('status').textContent).toBe('Texte affiché');
    expect(document.title).toBe('Aperçu de texte');
    const [url, init] = request.mock.calls[0] ?? [];
    expect(url).toBe('/d');
    expect(init).toMatchObject({
      headers: { Authorization: `Ticket ${TICKET}` },
      credentials: 'omit',
      cache: 'no-store',
    });
  });

  it('formats Markdown, the raw text one click away', async () => {
    await open('# Été\n\n- [x] fait', MARKDOWN);
    expect(formatted().querySelector('h1')?.textContent).toBe('Été');
    expect(plain().hidden).toBe(true);
    const raw = byId('raw');
    expect([byId('controls').hidden, raw.hidden, raw.getAttribute('aria-pressed')]).toEqual([
      false,
      false,
      'false',
    ]);
    raw.click();
    expect(raw.getAttribute('aria-pressed')).toBe('true');
    expect([plain().hidden, formatted().hidden]).toEqual([false, true]);
    expect(plain().textContent).toBe('# Été\n\n- [x] fait');
    raw.click();
    expect([plain().hidden, formatted().hidden]).toEqual([true, false]);
  });

  it('keeps the raw text of a Markdown file too large to format, and says so', async () => {
    await open('a'.repeat(MAX_FORMATTED_BYTES + 1), MARKDOWN);
    expect(plain().hidden).toBe(false);
    expect(byId('raw').hidden).toBe(true);
    expect(byId('raw-only').hidden).toBe(false);
    expect(byId('controls').hidden).toBe(false);
  });

  it('keeps the raw text when formatting fails', async () => {
    // Des milliers de citations emboîtées, qui occuperaient l'analyseur plus d'une minute.
    const source = '>'.repeat(100_000) + ' a';
    await open(source, MARKDOWN);
    expect(plain().hidden).toBe(false);
    expect(plain().textContent).toBe(source);
    expect(byId('raw-only').hidden).toBe(false);
  });

  it('cuts an endless line into pieces the browser can lay out, without changing the text', async () => {
    const source = `début\n${'{"a":"🎉"},'.repeat(20_000)}\nfin`;
    await open(source);
    expect(plain().textContent).toBe(source);
    const pieces = [...plain().children].map((e) => e.textContent);
    expect(pieces.length).toBeGreaterThan(10);
    expect(Math.max(...pieces.map((piece) => piece.length))).toBeLessThanOrEqual(10_001);
    // Aucun caractère coupé en deux.
    expect(
      pieces.every((piece) => !piece.includes('\ufffd') && encodeURIComponent(piece) !== ''),
    ).toBe(true);
  });

  it('leaves the arrows to a code or a table that scrolls sideways', async () => {
    const sent = await open('```\nun code\n```\n\ntexte', MARKDOWN);
    const code = formatted().querySelector('pre') as HTMLElement;
    code.focus();
    const arrow = () =>
      code.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    Object.defineProperty(code, 'scrollWidth', { value: 900, configurable: true });
    arrow();
    expect(sent().map((m) => m.type)).not.toContain('next');
    Object.defineProperty(code, 'scrollWidth', { value: 0, configurable: true });
    arrow();
    expect(sent().map((m) => m.type)).toContain('next');
  });

  it('says that a file is empty', async () => {
    await open('', MARKDOWN);
    expect(plain().textContent).toBe('Ce fichier est vide.');
    expect(byId('controls').hidden).toBe(true);
  });

  it('refuses any other type, and passes the keys of the application', async () => {
    request.mockImplementation(() => Promise.resolve(reply('<b>', 'text/html')));
    const { sent } = mountPage('text');
    stop = startTextViewer(window);
    await vi.waitFor(() => {
      expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
    });
    press('ArrowRight');
    press('Escape');
    expect(sent().map((m) => m.type)).toEqual(['error', 'next', 'close']);
  });
});
