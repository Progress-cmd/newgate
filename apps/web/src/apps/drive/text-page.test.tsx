import { act, configure, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DriveNode, type DriveText } from '../../lib/api.ts';
import type { ContentSender } from '../../lib/upload.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { SAVE_DELAY_MS } from './text-session.ts';

const t = fr.drive.text;
const office = fr.drive.office;
const ROOT = '0193a000-0000-7000-8000-000000000001';
const FOLDER = '0193a000-0000-7000-8000-000000000002';
const FILE = '0193a000-0000-7000-8000-000000000003';
const PATH = `/drive/text/${FILE}`;

const file = (overrides: Partial<DriveNode> = {}) => ({
  nodeId: FILE,
  kind: 'file' as const,
  parentId: FOLDER as string | null,
  name: 'notes.txt',
  sizeBytes: 12,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-08T09:00:00.000Z',
  trashedAt: null,
  preview: 'text' as const,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner' as const,
  owner: null,
  shared: false,
  trashedBy: null,
  scan: null,
  path: [
    { nodeId: ROOT, name: '' },
    { nodeId: FOLDER, name: 'Projets' },
  ],
  ...overrides,
});
const folder = { ...file(), nodeId: FOLDER, kind: 'folder' as const, name: 'Projets', path: [] };
const content = (overrides: Partial<DriveText> = {}): DriveText => ({
  name: 'notes.txt',
  text: 'bonjour',
  format: { bom: false, lineEnding: 'crlf' },
  convertedFrom: null,
  mixedLineEndings: false,
  damaged: false,
  contentId: 'c0',
  canWrite: true,
  heldBy: null,
  ...overrides,
});
const refusal = (status: number, slug: string, details = {}) =>
  new ApiError(status, `/problems/${slug}`, undefined, undefined, details);

beforeAll(async () => {
  // Appelée par CodeMirror quand il prend le focus ; absente de jsdom.
  Object.assign(document, { execCommand: () => false });
  await import('./text-page.tsx');
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function openPage(overrides: Partial<ApiClient> = {}, send?: ContentSender) {
  const api = {
    getDriveNode: vi.fn<ApiClient['getDriveNode']>((id) =>
      Promise.resolve(id === FILE ? file() : folder),
    ),
    getDriveRoot: vi.fn(() => Promise.resolve({ ...folder, nodeId: ROOT, kind: 'root' as const })),
    listDriveChildren: vi.fn(() => Promise.resolve({ items: [file()], next: null })),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 5000,
        reservedBytes: 0,
        limitBytes: 1e9,
        maxFileBytes: 1e9,
        officeEnabled: false,
        previewEnabled: true,
      }),
    ),
    listDriveVersions: vi.fn(() => Promise.resolve([])),
    startDriveUpload: vi.fn<ApiClient['startDriveUpload']>(() =>
      Promise.resolve({ uploadId: 'u1', expiresAt: '' }),
    ),
    readDriveText: vi.fn(() => Promise.resolve(content())),
    beginDriveText: vi.fn<ApiClient['beginDriveText']>(() =>
      Promise.resolve({ session: 's1', contentId: 'c0' }),
    ),
    renewDriveText: vi.fn(() => Promise.resolve({ contentId: 'c0' })),
    saveDriveText: vi.fn<ApiClient['saveDriveText']>(() => Promise.resolve({ contentId: 'c1' })),
    endDriveText: vi.fn(() => Promise.resolve()),
    ...overrides,
  } satisfies Partial<ApiClient>;
  return { ...renderApp({ path: PATH, api, ...(send === undefined ? {} : { send }) }), api };
}

/** Le champ vit dans un arbre à part, que `screen` ne traverse pas. */
const field = () =>
  waitFor(() => {
    const found = document
      .querySelector('[data-text-editor] > div')
      ?.shadowRoot?.querySelector<HTMLElement>('.cm-content');
    if (found === null || found === undefined) throw new Error('champ absent');
    return found;
  });
const shown = async () => EditorView.findFromDOM(await field())?.state.doc.toString();
async function type(text: string) {
  const view = EditorView.findFromDOM(await field());
  act(() => {
    view?.dispatch({ changes: { from: view.state.doc.length, insert: text } });
  });
}
const state = (text: string) => screen.findByText(text, { selector: '[data-text-state]' });
const button = (name: string) => screen.findByRole('button', { name });

describe('text page', () => {
  it('opens the text, and saves by itself what is typed, in the format of the file', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api } = openPage();
    expect(await shown()).toBe('bonjour');
    await state(t.state.saved);
    expect(api.beginDriveText).toHaveBeenCalledExactlyOnceWith(FILE, false);
    await type(' à tous');
    await state(t.state.unsaved);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await state(t.state.saved);
    expect(api.saveDriveText).toHaveBeenCalledExactlyOnceWith(FILE, 's1', {
      contentId: 'c0',
      text: 'bonjour à tous',
      format: { bom: false, lineEnding: 'crlf' },
    });
  });

  it('keeps its one session through the double mount of strict mode', async () => {
    configure({ reactStrictMode: true });
    try {
      const { api } = openPage();
      await state(t.state.saved);
      await type('!');
      fireEvent.keyDown(await field(), { key: 's', ctrlKey: true });
      await waitFor(() => {
        expect(api.saveDriveText).toHaveBeenCalledTimes(1);
      });
      expect(api.beginDriveText).toHaveBeenCalledTimes(1);
      expect(api.endDriveText).not.toHaveBeenCalled();
    } finally {
      configure({ reactStrictMode: false });
    }
  });

  it('gives the file back when the tab closes with nothing to save', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    fireEvent(window, new Event('pagehide'));
    expect(api.endDriveText).toHaveBeenCalledExactlyOnceWith(FILE, 's1');
  });

  it('has no accessibility violation', async () => {
    openPage({
      readDriveText: () => Promise.resolve(content({ convertedFrom: 'windows-1252' })),
    });
    await field();
    await state(t.state.saved);
    expect(await axeViolations()).toEqual([]);
  });

  it('saves at once with Ctrl+S, and never lets the browser save the page', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    await type('!');
    expect(fireEvent.keyDown(await field(), { key: 's', ctrlKey: true, composed: true })).toBe(
      false,
    );
    await waitFor(() => {
      expect(api.saveDriveText).toHaveBeenCalledTimes(1);
    });
    await state(t.state.saved);
  });

  it('saves then gives the file back when leaving', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    await type('!');
    await userEvent.click(screen.getByRole('link', { name: office.backLabel }));
    await screen.findByRole('heading', { name: 'Projets' });
    expect(api.saveDriveText).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(api.endDriveText).toHaveBeenCalledExactlyOnceWith(FILE, 's1');
    });
  });

  it('asks before leaving a text that cannot be saved', async () => {
    const { api } = openPage({
      saveDriveText: vi.fn(() => Promise.reject(refusal(0, 'network'))),
    });
    await state(t.state.saved);
    await type('!');
    await userEvent.click(screen.getByRole('link', { name: office.backLabel }));
    const dialog = await screen.findByRole('dialog', { name: office.leaveTitle });
    await userEvent.click(within(dialog).getByRole('button', { name: office.stay }));
    expect(await shown()).toBe('bonjour!');
    expect(await screen.findByText(t.offline)).toBeTruthy();
    expect(api.endDriveText).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('link', { name: office.backLabel }));
    await userEvent.click(await button(office.leave));
    await screen.findByRole('heading', { name: 'Projets' });
  });

  it('only shows the text to a reader, without taking the file nor offering its versions', async () => {
    const { api } = openPage({
      getDriveNode: vi.fn(() =>
        Promise.resolve(
          file({ access: 'viewer', parentId: null, owner: { id: 'u2', name: 'Chloé Martin' } }),
        ),
      ),
      readDriveText: () => Promise.resolve(content({ canWrite: false })),
    });
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
    expect(screen.getByText(t.reader)).toBeTruthy();
    expect(screen.queryByRole('button', { name: fr.drive.versions.open })).toBeNull();
    expect(screen.queryByRole('button', { name: t.undo })).toBeNull();
    expect(document.querySelector('[data-text-state]')).toBeNull();
    expect(api.beginDriveText).not.toHaveBeenCalled();
  });

  it('opens a damaged text for reading only, and says why', async () => {
    const { api } = openPage({ readDriveText: () => Promise.resolve(content({ damaged: true })) });
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
    expect(screen.getByText(t.damaged)).toBeTruthy();
    expect(api.beginDriveText).not.toHaveBeenCalled();
  });

  it('warns that saving changes an old encoding, until understood', async () => {
    openPage({ readDriveText: () => Promise.resolve(content({ convertedFrom: 'utf-16le' })) });
    expect(await screen.findByText(/UTF-16/)).toBeTruthy();
    await userEvent.click(await button(office.understood));
    expect(screen.queryByText(/UTF-16/)).toBeNull();
  });

  it('names who is writing, and tries again on request', async () => {
    const beginDriveText = vi
      .fn<ApiClient['beginDriveText']>()
      .mockRejectedValueOnce(refusal(409, 'text-in-use', { holder: 'Carol Acme' }))
      .mockResolvedValue({ session: 's2', contentId: 'c0' });
    openPage({ beginDriveText });
    expect(await screen.findByText(/^Carol Acme modifie ce fichier/)).toBeTruthy();
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
    await userEvent.click(await button(t.tryAgain));
    await state(t.state.saved);
    expect((await field()).getAttribute('aria-readonly')).toBeNull();
  });

  it('takes the file back from another tab when asked', async () => {
    const beginDriveText = vi
      .fn<ApiClient['beginDriveText']>()
      .mockRejectedValueOnce(refusal(409, 'text-open-elsewhere'))
      .mockResolvedValue({ session: 's2', contentId: 'c0' });
    openPage({ beginDriveText });
    await screen.findByText(t.elsewhere);
    await userEvent.click(await button(t.takeOver));
    await state(t.state.saved);
    expect(beginDriveText).toHaveBeenLastCalledWith(FILE, true);
    expect((await field()).getAttribute('aria-readonly')).toBeNull();
  });

  it('shows the current text by itself when it changed and nothing was typed', async () => {
    const readDriveText = vi
      .fn<ApiClient['readDriveText']>()
      .mockResolvedValueOnce(content())
      .mockResolvedValue(content({ text: 'nouveau', contentId: 'c5' }));
    openPage({
      readDriveText,
      beginDriveText: vi.fn(() => Promise.resolve({ session: 's1', contentId: 'c5' })),
    });
    await screen.findByText(t.reloaded);
    expect(await shown()).toBe('nouveau');
    expect(readDriveText).toHaveBeenCalledTimes(2);
  });

  it('puts the text beside the file when it changed elsewhere, then shows the current one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sent: File[] = [];
    const send: ContentSender = (_id, copy) => {
      sent.push(copy);
      return Promise.resolve();
    };
    const readDriveText = vi.fn<ApiClient['readDriveText']>(() => Promise.resolve(content()));
    const beginDriveText = vi.fn<ApiClient['beginDriveText']>(() =>
      Promise.resolve({ session: 's1', contentId: 'c0' }),
    );
    const startDriveUpload = vi.fn<ApiClient['startDriveUpload']>(() =>
      Promise.resolve({ uploadId: 'u1', expiresAt: '' }),
    );
    const saveDriveText = vi.fn(() => Promise.reject(refusal(409, 'text-changed')));
    openPage({ readDriveText, beginDriveText, startDriveUpload, saveDriveText }, send);
    await state(t.state.saved);
    await type('\nà moi');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await screen.findByText(t.changed);
    await state(t.state.failed);
    readDriveText.mockResolvedValue(content({ text: 'le leur', contentId: 'c9' }));
    beginDriveText.mockResolvedValue({ session: 's2', contentId: 'c9' });
    fireEvent.click(await button(t.copyBeside));
    await screen.findByText(/^Votre texte est dans « notes \(copie du .+\)\.txt »/);
    expect(startDriveUpload.mock.calls[0]?.[0]).toMatchObject({ parentId: FOLDER });
    expect(await sent[0]?.text()).toBe('bonjour\r\nà moi');
    expect(await shown()).toBe('le leur');
  });

  it('keeps the text on screen when the copy fails, and still offers to download it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage({
      saveDriveText: vi.fn(() => Promise.reject(refusal(409, 'text-changed'))),
      startDriveUpload: vi.fn(() => Promise.reject(refusal(507, 'quota-exceeded'))),
    });
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    fireEvent.click(await button(t.copyBeside));
    await screen.findByText(t.copyFailed);
    expect(await shown()).toBe('bonjour!');
    expect(await button(office.copy)).toBeTruthy();
  });

  it('asks before dropping the typed text for the current version', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api } = openPage({
      saveDriveText: vi.fn(() => Promise.reject(refusal(409, 'text-changed'))),
    });
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    fireEvent.click(await button(t.seeCurrent));
    const dialog = await screen.findByRole('dialog', { name: office.leaveTitle });
    expect(api.readDriveText).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: office.leave }));
    await waitFor(() => {
      expect(api.readDriveText).toHaveBeenCalledTimes(2);
    });
  });

  it('says why a text is refused, and saves it once shortened', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const saveDriveText = vi
      .fn<ApiClient['saveDriveText']>()
      .mockRejectedValueOnce(refusal(413, 'file-too-large'))
      .mockResolvedValue({ contentId: 'c1' });
    openPage({ saveDriveText });
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await screen.findByText(/^Ce texte dépasse/);
    expect((await field()).getAttribute('aria-readonly')).toBeNull();
    await type('?');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    await state(t.state.saved);
    expect(screen.queryByText(/^Ce texte dépasse/)).toBeNull();
  });

  it('keeps an unsaved text on screen when the session of the app ends', async () => {
    const { expireSession } = openPage();
    await state(t.state.saved);
    await type('!');
    act(() => {
      expireSession();
    });
    await screen.findByText(t.expired);
    expect(await shown()).toBe('bonjour!');
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
  });

  it('goes back to the welcome page when the session ends with nothing to lose', async () => {
    const { expireSession } = openPage();
    await state(t.state.saved);
    act(() => {
      expireSession();
    });
    expect(await button(fr.landing.signIn)).toBeTruthy();
  });

  it('says that the space is full, rather than blaming the server', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage({ saveDriveText: vi.fn(() => Promise.reject(refusal(507, 'quota-exceeded'))) });
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(await screen.findByText(new RegExp(fr.problems['quota-exceeded']))).toBeTruthy();
    expect(screen.queryByText(t.offline)).toBeNull();
  });

  it('keeps the warning in place while it tries again and while one types', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage({ saveDriveText: vi.fn(() => Promise.reject(refusal(0, 'network'))) });
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    const warning = await screen.findByText(t.offline);
    await type('?');
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    // Le même élément : un lecteur d'écran ne le relit pas.
    expect(warning.isConnected).toBe(true);
  });

  it('freezes a text whose file does not open for writing, and says why', async () => {
    openPage({
      beginDriveText: vi.fn(() => Promise.reject(refusal(413, 'file-too-large'))),
    });
    await screen.findByText(/^Ce fichier dépasse/);
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
  });

  it('writes nothing more once it leaves, while the next page loads', async () => {
    openPage();
    await state(t.state.saved);
    const left = await field();
    fireEvent.click(screen.getByRole('link', { name: office.backLabel }));
    await screen.findByRole('heading', { name: 'Projets' });
    expect(left.getAttribute('aria-readonly')).toBe('true');
  });

  it('saves what slipped in when it is taken away without a question', async () => {
    const saveDriveText = vi.fn<ApiClient['saveDriveText']>(() =>
      Promise.resolve({ contentId: 'c1' }),
    );
    const { api, unmount } = openPage({ saveDriveText });
    await state(t.state.saved);
    await type('!');
    unmount();
    await waitFor(() => {
      expect(api.endDriveText).toHaveBeenCalledTimes(1);
    });
    expect(saveDriveText.mock.calls[0]?.[2].text).toBe('bonjour!');
  });

  it('saves nothing that one chose to drop', async () => {
    const saveDriveText = vi.fn<ApiClient['saveDriveText']>(() =>
      Promise.reject(refusal(0, 'network')),
    );
    const { api } = openPage({ saveDriveText });
    await state(t.state.saved);
    await type('!');
    await userEvent.click(screen.getByRole('link', { name: office.backLabel }));
    await userEvent.click(await button(office.leave));
    await waitFor(() => {
      expect(api.endDriveText).toHaveBeenCalledTimes(1);
    });
    expect(saveDriveText).toHaveBeenCalledTimes(1);
  });

  it('leaves by itself once the text is saved while it asks', async () => {
    const saveDriveText = vi
      .fn<ApiClient['saveDriveText']>()
      .mockRejectedValueOnce(refusal(0, 'network'))
      .mockResolvedValue({ contentId: 'c1' });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage({ saveDriveText });
    await state(t.state.saved);
    await type('!');
    fireEvent.click(screen.getByRole('link', { name: office.backLabel }));
    await screen.findByRole('dialog', { name: office.leaveTitle });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    await screen.findByRole('heading', { name: 'Projets' });
  });

  it('saves when the page goes to the background', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    await type('!');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => {
      expect(api.saveDriveText).toHaveBeenCalledTimes(1);
    });
  });

  it('lets the browser ask before closing an unsaved text, and saves it meanwhile', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(true);
    await type('!');
    expect(fireEvent(window, new Event('beforeunload', { cancelable: true }))).toBe(false);
    fireEvent(window, new Event('pagehide'));
    expect(api.endDriveText).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(api.saveDriveText).toHaveBeenCalledTimes(1);
    });
  });

  it('reads the file again when the browser brings back a page it had put aside', async () => {
    const { api } = openPage();
    await state(t.state.saved);
    fireEvent(window, new Event('pagehide'));
    fireEvent(window, Object.assign(new Event('pageshow'), { persisted: true }));
    await waitFor(() => {
      expect(api.readDriveText).toHaveBeenCalledTimes(2);
    });
    await state(t.state.saved);
    expect(api.beginDriveText).toHaveBeenCalledTimes(2);
  });

  it('writes nothing more while the copy leaves', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openPage(
      { saveDriveText: vi.fn(() => Promise.reject(refusal(409, 'text-changed'))) },
      () => new Promise(() => undefined),
    );
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    fireEvent.click(await button(t.copyBeside));
    await button(t.copying);
    expect((await field()).getAttribute('aria-readonly')).toBe('true');
  });

  it('shortens the name of a copy that would be too long', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const long = `${'n'.repeat(250)}.txt`;
    const startDriveUpload = vi.fn<ApiClient['startDriveUpload']>(() =>
      Promise.resolve({ uploadId: 'u1', expiresAt: '' }),
    );
    openPage(
      {
        getDriveNode: vi.fn<ApiClient['getDriveNode']>(() => Promise.resolve(file({ name: long }))),
        saveDriveText: vi.fn(() => Promise.reject(refusal(409, 'text-changed'))),
        startDriveUpload,
      },
      () => Promise.resolve(),
    );
    await state(t.state.saved);
    await type('!');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    fireEvent.click(await button(t.copyBeside));
    await waitFor(() => {
      expect(startDriveUpload).toHaveBeenCalled();
    });
    const name = startDriveUpload.mock.calls[0]?.[0].name ?? '';
    expect(name).toMatch(/ \(copie du .+\)\.txt$/);
    expect(name.length).toBeLessThanOrEqual(255);
  });

  it('tells a reader who is writing, and nobody that an untouched text is not saved', async () => {
    const heldBy = { me: false, name: 'Carol Acme' };
    const reader = openPage({
      readDriveText: () => Promise.resolve(content({ canWrite: false, heldBy })),
    });
    expect(await screen.findByText(/^Carol Acme modifie ce fichier/)).toBeTruthy();
    reader.unmount();
    openPage({
      beginDriveText: vi.fn(() =>
        Promise.reject(refusal(409, 'text-in-use', { holder: 'Carol Acme' })),
      ),
    });
    await button(t.tryAgain);
    expect(document.querySelector('[data-text-state]')).toBeNull();
  });

  it.each([
    [refusal(404, 'not-found'), office.notFoundText],
    [refusal(422, 'not-editable'), t.notText],
    [refusal(413, 'file-too-large'), /^Ce fichier dépasse/],
    [refusal(409, 'file-infected'), fr.drive.scan.blockedInfected],
  ])('explains why a file does not open: %o', async (error, text) => {
    openPage({ readDriveText: () => Promise.reject(error) });
    expect(await screen.findByText(text)).toBeTruthy();
  });
});
