import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiClient, DriveNode, DriveText } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';
import { PREVIEW_LOST_MS } from './preview-feed.ts';

const t = fr.drive.text;
const md = t.format;
const FILE = '0193a000-0000-7000-8000-000000000003';
const FOLDER = '0193a000-0000-7000-8000-000000000002';

const node = (name: string): DriveNode => ({
  nodeId: FILE,
  kind: 'file',
  parentId: FOLDER,
  name,
  sizeBytes: 12,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-08T09:00:00.000Z',
  trashedAt: null,
  preview: 'text',
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  scan: null,
});

let wide = true;
beforeAll(async () => {
  Object.assign(document, { execCommand: () => false });
  await import('./text-page.tsx');
}, 60_000);
beforeEach(() => {
  wide = true;
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    Object.assign(new EventTarget(), {
      matches: query === '(width >= 48rem)' && wide,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function openPage({
  name = 'notes.md',
  text = {},
  contentOrigin = CONFIG.contentOrigin,
}: { name?: string; text?: Partial<DriveText>; contentOrigin?: string | null } = {}) {
  const api = {
    getDriveNode: () => Promise.resolve({ ...node(name), path: [] }),
    readDriveText: () =>
      Promise.resolve({
        name,
        text: 'mot',
        format: { bom: false, lineEnding: 'lf' as const },
        convertedFrom: null,
        mixedLineEndings: false,
        damaged: false,
        contentId: 'c0',
        canWrite: true,
        heldBy: null,
        ...text,
      }),
    beginDriveText: () => Promise.resolve({ session: 's1', contentId: 'c0' }),
    renewDriveText: () => Promise.resolve({ contentId: 'c0' }),
    saveDriveText: () => Promise.resolve({ contentId: 'c1' }),
    endDriveText: () => Promise.resolve(),
  } satisfies Partial<ApiClient>;
  return renderApp({
    path: `/drive/text/${FILE}`,
    api,
    config: { ...CONFIG, contentOrigin },
  });
}
const editor = () =>
  waitFor(() => {
    const content = document
      .querySelector('[data-text-editor] > div')
      ?.shadowRoot?.querySelector<HTMLElement>('.cm-content');
    const view = content == null ? null : EditorView.findFromDOM(content);
    if (view === null) throw new Error('champ absent');
    return view;
  });
const theFrame = () => screen.findByTitle<HTMLIFrameElement>(/^Aperçu de /);
async function listen() {
  const frame = await theFrame();
  const target = frame.contentWindow;
  if (target === null) throw new Error('cadre sans fenêtre');
  return { frame, target, post: vi.fn() };
}
const say = (
  type: string,
  source: Window | null,
  { origin = 'null', port }: { origin?: string; port?: unknown } = {},
) => {
  const event = new MessageEvent('message', {
    data: { source: 'newgate-viewer', type },
    origin,
    source,
  });
  Object.defineProperty(event, 'ports', { value: port === undefined ? [] : [port] });
  act(() => {
    window.dispatchEvent(event);
  });
};
const sent = (text: string) => [text];

describe('page of a Markdown file (D-129)', () => {
  it('shows the result beside the text, on the content origin and in a closed frame', async () => {
    openPage();
    const { frame, target, post } = await listen();
    expect(frame.getAttribute('src')).toBe(
      `${CONFIG.contentOrigin ?? ''}/v/text.html#live=1&lang=fr`,
    );
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-popups allow-popups-to-escape-sandbox',
    );
    expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.queryByRole('tablist')).toBeNull();
    say('live', target, { port: { postMessage: post } });
    expect(post.mock.calls).toEqual([sent('mot')]);
    say('shown', target);
    const view = await editor();
    act(() => {
      view.dispatch({ changes: { from: 3, insert: ' de plus' } });
    });
    await waitFor(() => {
      expect(post.mock.calls.at(-1)).toEqual(sent('mot de plus'));
    });
    expect(await axeViolations()).toEqual([]);
  });

  it('gives the text to nobody else, whoever asks for it', async () => {
    openPage();
    const { target, post } = await listen();
    const port = { postMessage: post };
    say('live', window, { port });
    say('live', null, { port });
    say('live', target, { origin: 'https://evil.example.test', port });
    // Sans canal : rien où envoyer.
    say('live', target);
    expect(post).not.toHaveBeenCalled();
    say('live', target, { port });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('formats with the buttons, and gives the keyboard back to the text', async () => {
    openPage();
    const view = await editor();
    const tools = await screen.findByRole('group', { name: md.tools });
    expect(
      within(tools)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([md.bold, md.italic, md.heading, md.list, md.task, md.link]);
    expect(within(tools).getByRole('button', { name: md.bold }).title).toBe(`${md.bold} (Ctrl+B)`);
    await userEvent.click(within(tools).getByRole('button', { name: md.bold }));
    expect(view.state.doc.toString()).toBe('**mot**');
    expect(view.hasFocus).toBe(true);
    await userEvent.click(within(tools).getByRole('button', { name: md.task }));
    expect(view.state.doc.toString()).toBe('- [ ] **mot**');
  });

  it('has two tabs on a small screen, the text first', async () => {
    wide = false;
    openPage();
    const { target, post } = await listen();
    const list = await screen.findByRole('tablist', { name: t.preview.tabs });
    const [write, preview] = within(list).getAllByRole('tab');
    if (write === undefined || preview === undefined) throw new Error('onglets absents');
    expect([write.textContent, preview.textContent]).toEqual([t.preview.write, t.preview.show]);
    expect(write.getAttribute('aria-selected')).toBe('true');
    const panel = () => screen.getByRole('tabpanel');
    expect(panel().hasAttribute('data-text-editor')).toBe(true);
    say('live', target, { port: { postMessage: post } });
    // Caché : rien ne sert de le tenir à jour.
    expect(post).not.toHaveBeenCalled();
    expect(await axeViolations()).toEqual([]);

    await userEvent.click(preview);
    expect(preview.getAttribute('aria-selected')).toBe('true');
    expect(panel().contains(await theFrame())).toBe(true);
    expect(post.mock.calls).toEqual([sent('mot')]);
    // Ces boutons agissent sur un texte qu'on ne voit plus.
    expect(screen.queryByRole('group', { name: md.tools })).toBeNull();
    expect(screen.queryByRole('button', { name: t.undo })).toBeNull();

    fireEvent.keyDown(preview, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(write);
    expect(panel().hasAttribute('data-text-editor')).toBe(true);
    expect([write.tabIndex, preview.tabIndex]).toEqual([0, -1]);
  });

  it('never leaves the keyboard nowhere, the text hidden behind its tab', async () => {
    wide = false;
    openPage({ text: { mixedLineEndings: true } });
    await theFrame();
    const preview = screen.getByRole('tab', { name: t.preview.show });
    await userEvent.click(preview);
    await userEvent.click(screen.getByRole('button', { name: fr.drive.office.understood }));
    await waitFor(() => {
      expect(document.activeElement).toBe(preview);
    });
  });

  it('says when the preview does not answer, the text still being written, and tries again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage();
    const { frame } = await listen();
    await act(() => vi.advanceTimersByTimeAsync(PREVIEW_LOST_MS));
    expect(screen.getByText(t.preview.lost)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: t.preview.retry }));
    expect(screen.queryByText(t.preview.lost)).toBeNull();
    const next = await listen();
    expect(next.frame).not.toBe(frame);
    expect(document.activeElement).toBe(next.frame);
    say('live', next.target, { port: { postMessage: next.post } });
    expect(next.post).toHaveBeenCalledTimes(1);
  });

  it('shows the result to a reader too, without any button to write', async () => {
    openPage({ text: { canWrite: false } });
    await theFrame();
    expect(screen.queryByRole('group', { name: md.tools })).toBeNull();
  });

  it('writes without a preview where the instance has no content origin', async () => {
    openPage({ contentOrigin: null });
    await editor();
    expect(await screen.findByRole('group', { name: md.tools })).toBeTruthy();
    expect(screen.queryByTitle(/^Aperçu de /)).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });

  it('changes nothing for another text', async () => {
    wide = false;
    openPage({ name: 'notes.txt' });
    await editor();
    await screen.findByRole('button', { name: t.undo });
    expect(screen.queryByTitle(/^Aperçu de /)).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('group', { name: md.tools })).toBeNull();
  });
});
