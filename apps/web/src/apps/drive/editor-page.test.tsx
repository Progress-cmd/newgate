import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DriveNode } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { MAX_EDITABLE_BYTES } from './editable.ts';
import { ACTIVITY_MS, CONFIRM_MS, SILENCE_MS } from './editor-session.ts';

const t = fr.drive.office;
const ROOT = '0193a000-0000-7000-8000-000000000001';
const FOLDER = '0193a000-0000-7000-8000-000000000002';
const FILE = '0193a000-0000-7000-8000-000000000003';
const EDITOR = 'https://office.newgate.localhost';
const TOKEN = 'jeton-tres-secret';
const TTL = Date.now() + 8 * 3_600_000;
const PATH = `/drive/edit/${FILE}`;
const CLEAN = {
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
} as const;

const file = (overrides: Partial<DriveNode> = {}) => ({
  nodeId: FILE,
  kind: 'file' as const,
  parentId: FOLDER,
  name: 'rapport.docx',
  sizeBytes: 3000,
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-08T09:00:00.000Z',
  trashedAt: null,
  preview: null,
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

/** Formulaires envoyés : jsdom ne navigue pas. */
let posted: { action: string; method: string; target: string; fields: Record<string, string> }[];

beforeAll(async () => {
  await import('./editor-page.tsx');
}, 60_000);

beforeEach(() => {
  posted = [];
  vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
    this: HTMLFormElement,
  ) {
    posted.push({
      action: this.action,
      method: this.method,
      target: this.target,
      fields: Object.fromEntries(
        [...new FormData(this)].map(([k, v]) => [k, typeof v === 'string' ? v : v.name]),
      ),
    });
  });
});

afterEach(() => {
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function openPage(overrides: Partial<ApiClient> = {}, path = PATH) {
  const api = {
    getDriveNode: vi.fn((id: string) => Promise.resolve(id === FILE ? file() : folder)),
    listDriveChildren: vi.fn(() => Promise.resolve({ items: [file()], next: null })),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 5000,
        reservedBytes: 0,
        limitBytes: 1e9,
        maxFileBytes: 1e9,
        officeEnabled: true,
        previewEnabled: false,
      }),
    ),
    listDriveVersions: vi.fn(() => Promise.resolve([])),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: '' }),
    ),
    openDriveEditor: vi.fn(() =>
      Promise.resolve({
        action: `${EDITOR}/browser/abc/cool.html?WOPISrc=http%3A%2F%2Fcore%2Fwopi%2Ffiles%2F${FILE}`,
        accessToken: TOKEN,
        accessTokenTtl: TTL,
      }),
    ),
    ...overrides,
  } satisfies Partial<ApiClient>;
  return { ...renderApp({ path, api }), api };
}

const editorFrame = () => screen.findByTitle<HTMLIFrameElement>(`Éditeur : rapport.docx`);

/** Messages de l'éditeur, comme le vrai les envoie. */
async function editor() {
  const frame = await editorFrame();
  const source = frame.contentWindow;
  if (source === null) throw new Error('iframe sans fenêtre');
  const sent: { MessageId: string; Values: Record<string, unknown> }[] = [];
  vi.spyOn(source, 'postMessage').mockImplementation(((data: string, target: string) => {
    expect(target).toBe(EDITOR);
    sent.push(JSON.parse(data) as (typeof sent)[number]);
  }) as typeof source.postMessage);
  const say = (MessageId: string, Values: object = {}) => {
    act(() => {
      const data = JSON.stringify({ MessageId, SendTime: 1, Values });
      window.dispatchEvent(new MessageEvent('message', { data, origin: EDITOR, source }));
    });
  };
  const load = () => {
    say('App_LoadingStatus', { Status: 'Frame_Ready' });
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:00.000Z' });
    say('App_LoadingStatus', { Status: 'Document_Loaded' });
  };
  return { frame, sent, say, load };
}

const confirmTimeout = () => act(() => vi.advanceTimersByTimeAsync(CONFIRM_MS));
const fakeTimers = () => vi.useFakeTimers({ shouldAdvanceTime: true });

describe('editor page', () => {
  it('takes back to « Partagés avec moi », and hides the versions from a reader (D-123)', async () => {
    const owner = { id: 'u2', name: 'Chloé Martin' };
    const shared = { ...file(), parentId: null, path: [], owner, access: 'viewer' as const };
    openPage({ getDriveNode: vi.fn(() => Promise.resolve(shared)) });
    await editorFrame();
    expect(screen.getByRole('link', { name: t.backLabel }).getAttribute('href')).toBe(
      '/drive/shared',
    );
    expect(screen.queryByRole('button', { name: fr.drive.versions.open })).toBeNull();
  });

  it('fills the frame by a POST form: the token is in no address, no storage, not on the page', async () => {
    const { container } = openPage();
    const frame = await editorFrame();
    expect(posted).toEqual([
      {
        action: expect.stringMatching(
          new RegExp(`^${EDITOR}/browser/abc/cool\\.html\\?WOPISrc=.+&lang=fr$`),
        ) as string,
        method: 'post',
        target: frame.name,
        fields: {
          access_token: TOKEN,
          access_token_ttl: String(TTL),
          // La barre d'état du tableur (somme, moyenne) n'est pas citée : elle reste affichée.
          ui_defaults:
            'UIMode=compact;TextSidebar=false;SpreadsheetSidebar=false;PresentationSidebar=false;TextStatusbar=false;PresentationStatusbar=false',
        },
      },
    ]);
    expect(frame.name).not.toBe('');
    expect(posted[0]?.action).not.toContain(TOKEN);
    expect(container.ownerDocument.documentElement.outerHTML).not.toContain(TOKEN);
    expect(
      JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]),
    ).not.toContain(TOKEN);
  });

  it('gives the frame the strict minimum', async () => {
    openPage();
    const frame = await editorFrame();
    expect(frame.getAttribute('sandbox')).toBe(
      'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
    );
    expect(frame.getAttribute('allow')).toBe(`clipboard-write ${EDITOR}; fullscreen ${EDITOR}`);
  });

  it('has a small bar: back to the folder, name, versions, source code', async () => {
    const { api } = openPage();
    const user = userEvent.setup();
    await editorFrame();
    expect(screen.getByRole('heading', { level: 1, name: 'rapport.docx' })).toBeTruthy();
    expect(screen.getByRole('link', { name: t.backLabel }).getAttribute('href')).toBe(
      `/drive/${FOLDER}`,
    );
    expect(screen.getByRole('link', { name: fr.footer.source })).toBeTruthy();
    expect(document.title).toBe('rapport.docx – Fichiers · NewGate');
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: fr.drive.versions.open }));
    expect(
      await screen.findByRole('dialog', { name: 'Versions de « rapport.docx »' }),
    ).toBeTruthy();
    expect(api.listDriveVersions).toHaveBeenCalledWith(FILE);
  });

  it('lists the versions even when the name of the file could not be read', async () => {
    const { api } = openPage({
      getDriveNode: vi.fn(() => Promise.reject(new ApiError(503, '/problems/unavailable'))),
    });
    const user = userEvent.setup();
    await screen.findByTitle<HTMLIFrameElement>('Éditeur : Fichiers');
    await user.click(screen.getByRole('button', { name: fr.drive.versions.open }));
    expect(await screen.findByRole('dialog', { name: 'Versions de « Fichier »' })).toBeTruthy();
    expect(api.listDriveVersions).toHaveBeenCalledWith(FILE);
  });

  // L'éditeur tient le verrou : restaurer échouerait toujours, avec un message trompeur.
  it('sends back to the folder to restore a version', async () => {
    const versions = [
      {
        versionId: null,
        sizeBytes: 3000,
        authorId: 'a',
        authorName: 'Alice',
        scan: CLEAN,
        at: '2026-12-08T09:00:00.000Z',
      },
      {
        versionId: 'v1',
        sizeBytes: 2000,
        authorId: 'a',
        authorName: 'Alice',
        scan: CLEAN,
        at: '2026-12-02T09:00:00.000Z',
      },
    ];
    openPage({ listDriveVersions: vi.fn(() => Promise.resolve(versions)) });
    const user = userEvent.setup();
    await editorFrame();
    await user.click(screen.getByRole('button', { name: fr.drive.versions.open }));
    const dialog = await screen.findByRole('dialog', { name: 'Versions de « rapport.docx »' });
    expect(await within(dialog).findByText(fr.drive.versions.fromEditor)).toBeTruthy();
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(2);
    expect(within(dialog).queryByRole('button', { name: /Restaurer/ })).toBeNull();
  });

  describe('file held by an interrupted session', () => {
    const UNTIL = '2026-12-13T14:42:00.000Z';
    const at = new Date(UNTIL);
    const frenchClock = `${String(at.getHours())} h ${String(at.getMinutes()).padStart(2, '0')}`;
    const englishClock = new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(at);
    const oneSpace = {
      normalizer: (text: string) => text.replaceAll(/\s+/g, ' ').trim(),
      // La zone vocale répète la phrase un instant : seule la phrase affichée compte.
      ignore: '[aria-live]',
    };
    const sessionOf = (extra: object = {}) => ({
      action: `${EDITOR}/browser/abc/cool.html?WOPISrc=http%3A%2F%2Fcore%2Fwopi%2Ffiles%2F${FILE}`,
      accessToken: TOKEN,
      accessTokenTtl: TTL,
      ...extra,
    });
    const held = () => vi.fn(() => Promise.resolve(sessionOf({ lockedUntil: UNTIL })));
    const note = () => screen.queryByText(/^Si le fichier s/, { ignore: '[aria-live]' });

    it('says until when, in the time of the user, without offering to force it', async () => {
      openPage({ openDriveEditor: held() });
      await editorFrame();
      const text = await screen.findByText(
        `Si le fichier s'ouvre en lecture seule, une session interrompue le réserve encore, jusqu'à ${frenchClock} au plus. Rouvrez-le ensuite.`,
        oneSpace,
      );
      // Une information, pas une alerte : l'éditeur reste le sujet de la page.
      expect(text.closest('[role="alert"]')).toBeNull();
      expect(within(text.closest('main') ?? document.body).queryAllByRole('button')).toHaveLength(
        1,
      );
      expect(await axeViolations()).toEqual([]);
    });

    it('says it in English, with the clock of that language', async () => {
      const { i18n } = openPage({ openDriveEditor: held() });
      await editorFrame();
      await act(() => i18n.changeLanguage('en'));
      expect(
        await screen.findByText(
          `If the file opens read-only, an interrupted session still holds it until ${englishClock} at the latest. Reopen it afterwards.`,
          oneSpace,
        ),
      ).toBeTruthy();
    });

    it('says nothing when no session holds the file', async () => {
      openPage();
      const { load } = await editor();
      load();
      expect(note()).toBeNull();
    });

    it('goes away at the first modification, which proves that the file is not read-only', async () => {
      openPage({ openDriveEditor: held() });
      const { load, say } = await editor();
      load();
      expect(await screen.findByText(/^Si le fichier s/, { ignore: '[aria-live]' })).toBeTruthy();
      say('Doc_ModifiedStatus', { Modified: true });
      expect(note()).toBeNull();
    });

    it('can be dismissed', async () => {
      const user = userEvent.setup();
      openPage({ openDriveEditor: held() });
      await editorFrame();
      await screen.findByText(/^Si le fichier s/, { ignore: '[aria-live]' });
      await user.click(screen.getByRole('button', { name: t.understood }));
      expect(note()).toBeNull();
    });

    it('gives way to a refusal of the editor', async () => {
      fakeTimers();
      openPage({ openDriveEditor: held() });
      const ed = await editor();
      ed.load();
      expect(await screen.findByText(/^Si le fichier s/, { ignore: '[aria-live]' })).toBeTruthy();
      ed.say('Doc_ModifiedStatus', { Modified: true });
      ed.say('Doc_ModifiedStatus', { Modified: false });
      await confirmTimeout();
      expect((await screen.findByRole('alert')).textContent).toContain(t.unsaved);
      expect(note()).toBeNull();
    });

    it('does not appear when the token is renewed: the lock is then our own', async () => {
      fakeTimers();
      const opened = vi
        .fn()
        .mockResolvedValueOnce(sessionOf({ accessTokenTtl: Date.now() + 4 * 60_000 }))
        .mockResolvedValue(sessionOf({ accessToken: 'jeton-2', lockedUntil: UNTIL }));
      openPage({ openDriveEditor: opened });
      const { say, load } = await editor();
      load();
      say('App_TokenExpired');
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(opened).toHaveBeenCalledTimes(2);
      expect(note()).toBeNull();
    });

    it('does not come back when the file is reopened after a refusal: the lock is then our own', async () => {
      fakeTimers();
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const opened = held();
      openPage({ openDriveEditor: opened });
      const ed = await editor();
      ed.load();
      expect(await screen.findByText(/^Si le fichier s/, { ignore: '[aria-live]' })).toBeTruthy();
      ed.say('Doc_ModifiedStatus', { Modified: true });
      ed.say('Doc_ModifiedStatus', { Modified: false });
      await confirmTimeout();
      ed.say('App_TokenExpired');
      await user.click(await screen.findByRole('button', { name: t.reopen }));
      await user.click(await screen.findByRole('button', { name: t.leave }));
      await waitFor(() => {
        expect(posted).toHaveLength(2);
      });
      expect(opened).toHaveBeenCalledTimes(2);
      expect(note()).toBeNull();
    });
  });

  it('opens one session only, even if the drive is read again', async () => {
    const { api, services } = openPage();
    await editorFrame();
    await act(() => services.queryClient.invalidateQueries({ queryKey: ['drive'] }));
    expect(api.openDriveEditor).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(1);
  });

  it('says what to touch on a phone, where the editor opens for reading, until the first edit', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }));
    openPage();
    const { load, say } = await editor();
    expect(screen.queryByText(t.touchHelp)).toBeNull();
    load();
    expect(screen.getByText(t.touchHelp)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    say('Doc_ModifiedStatus', { Modified: true });
    expect(screen.queryByText(t.touchHelp)).toBeNull();
    say('Doc_ModifiedStatus', { Modified: false });
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:05.000Z' });
    expect(screen.queryByText(t.touchHelp)).toBeNull();
    vi.unstubAllGlobals();
  });

  it('does not speak of touching on a computer', async () => {
    openPage();
    const { load } = await editor();
    load();
    expect(screen.queryByText(t.touchHelp)).toBeNull();
  });

  it('ignores a message from another origin', async () => {
    openPage();
    const { frame, sent } = await editor();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: JSON.stringify({
            MessageId: 'App_LoadingStatus',
            Values: { Status: 'Frame_Ready' },
          }),
          origin: 'https://evil.example',
          source: frame.contentWindow,
        }),
      );
    });
    expect(sent).toEqual([]);
  });

  it('says that the editor does not respond after 30 s, with a retry and a download', async () => {
    fakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { api } = openPage();
    await editorFrame();
    await act(() => vi.advanceTimersByTimeAsync(SILENCE_MS));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(t.silent);
    expect(within(alert).getByRole('button', { name: t.downloadSaved })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(within(alert).getByRole('button', { name: t.retry }));
    await waitFor(() => {
      expect(api.openDriveEditor).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(posted).toHaveLength(2);
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that a file is not found, whatever the reason', async () => {
    openPage({
      getDriveNode: vi.fn(() => Promise.reject(new ApiError(404, '/problems/not-found'))),
      openDriveEditor: vi.fn(() => Promise.reject(new ApiError(404, '/problems/not-found'))),
    });
    expect(await screen.findByRole('heading', { level: 1, name: t.notFound })).toBeTruthy();
    expect(document.querySelector('iframe')).toBeNull();
    expect(await axeViolations()).toEqual([]);
  });

  it.each([
    ['the size', { sizeBytes: MAX_EDITABLE_BYTES + 1 }, /dépasse 104,9\s?Mo/],
    ['the format', { name: 'rapport.doc' }, t.wrongFormat],
    ['the content', {}, t.wrongContent],
  ])('says when %s prevents the opening, and offers the download', async (_why, node, text) => {
    const { api } = openPage({
      getDriveNode: vi.fn(() => Promise.resolve(file(node))),
      openDriveEditor: vi.fn(() => Promise.reject(new ApiError(422, '/problems/not-editable'))),
    });
    const user = userEvent.setup();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(text);
    await user.click(within(alert).getByRole('button', { name: fr.drive.download }));
    expect(api.issueDriveDownload).toHaveBeenCalledWith(FILE);
  });

  it('says at download that the document carries macros (D-125)', async () => {
    openPage({
      getDriveNode: vi.fn(() => Promise.resolve(file({ name: 'rapport.docm', macros: true }))),
      openDriveEditor: vi.fn(() => Promise.reject(new ApiError(422, '/problems/not-editable'))),
    });
    const user = userEvent.setup();
    const alert = await screen.findByRole('alert');
    expect(screen.queryByText(fr.drive.scan.macrosAdvice)).toBeNull();
    await user.click(within(alert).getByRole('button', { name: fr.drive.download }));
    expect(await screen.findByText(new RegExp(fr.drive.scan.macrosAdvice))).toBeTruthy();
  });

  it('explains another refusal and lets retry', async () => {
    openPage({
      openDriveEditor: vi.fn(() => Promise.reject(new ApiError(503, '/problems/unavailable'))),
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(fr.problems.unavailable);
    expect(within(alert).getByRole('button', { name: t.retry })).toBeTruthy();
  });
});

describe('unsaved work', () => {
  async function refused() {
    fakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const view = openPage();
    const ed = await editor();
    ed.load();
    ed.say('Doc_ModifiedStatus', { Modified: true });
    ed.say('Doc_ModifiedStatus', { Modified: false });
    await confirmTimeout();
    return { ...view, ...ed, user };
  }
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it('shows a lasting alert outside the frame, with a copy of the open document', async () => {
    const { user, sent } = await refused();
    const alert = await screen.findByRole('alert');
    for (const text of [t.unsaved, t.unsavedCause, t.discardWarning]) {
      expect(alert.textContent).toContain(text);
    }
    expect(await axeViolations()).toEqual([]);
    await user.click(within(alert).getByRole('button', { name: t.copy }));
    expect(sent.at(-1)).toMatchObject({
      MessageId: 'Action_Export',
      Values: { Format: 'docx', Notify: true },
    });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('alert').textContent).toContain(t.unsaved);
    expect(within(screen.getByRole('alert')).getByText(t.copyFailed)).toBeTruthy();
  });

  it('asks before leaving, keeps the frame meanwhile, and leaves only on request', async () => {
    const { user, frame } = await refused();
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    await confirmTimeout();
    const dialog = await screen.findByRole('dialog', { name: t.leaveTitle });
    expect(frame.isConnected).toBe(true);
    expect(within(dialog).getByRole('button', { name: t.copy })).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: t.stay }));
    await user.click(within(dialog).getByRole('button', { name: t.stay }));
    expect(screen.queryByRole('dialog', { name: t.leaveTitle })).toBeNull();
    expect(frame.isConnected).toBe(true);
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    await confirmTimeout();
    await user.click(await screen.findByRole('button', { name: t.leave }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Projets' })).toBeTruthy();
    expect(frame.isConnected).toBe(false);
  });

  it('warns before the tab closes, only while something is unsaved', async () => {
    const { say } = await refused();
    expect(unload()).toBe(true);
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    expect(unload()).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // Sans question, la page part avant toute réponse de l'éditeur : l'enregistrement doit partir aussitôt.
  it('sends a save at once when the tab closes on a spreadsheet without a question', async () => {
    openPage();
    const { load, say, sent } = await editor();
    load();
    say('Doc_PartChanged', { DocType: 'spreadsheet' });
    sent.length = 0;
    expect(unload()).toBe(false);
    expect(sent.map((m) => m.Values.Command ?? m.MessageId)).toEqual([
      '.uno:AcceptFormula',
      'Action_Save',
    ]);
  });

  it('warns before the tab closes on a cell still being typed', async () => {
    fakeTimers();
    openPage();
    const { load, say, sent } = await editor();
    load();
    say('Doc_PartChanged', { DocType: 'spreadsheet' });
    expect(unload()).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(ACTIVITY_MS));
    say('Get_User_State_Resp', { Elapsed: 0 });
    expect(sent.at(-1)?.MessageId).toBe('Action_Copy');
    say('Action_Copy_Resp', { content: '{"text/html":"<p>12 rue</p>"}' });
    expect(unload()).toBe(true);
  });

  it('leaves an unmodified document without a question', async () => {
    openPage();
    const user = userEvent.setup();
    const { load, say } = await editor();
    load();
    expect(unload()).toBe(false);
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Projets' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('saves first, then leaves without a question once the text is stored', async () => {
    openPage();
    const user = userEvent.setup();
    const { frame, load, say } = await editor();
    load();
    say('Doc_ModifiedStatus', { Modified: true });
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    expect(screen.getByRole('status').textContent).toBe(t.saving);
    say('Action_Save_Resp', { success: true });
    say('Doc_ModifiedStatus', { Modified: false });
    expect(frame.isConnected).toBe(true);
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:05.000Z' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Projets' })).toBeTruthy();
  });

  it('leaves by itself when the text is stored while the question is asked', async () => {
    const { user, say } = await refused();
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    await confirmTimeout();
    await screen.findByRole('dialog', { name: t.leaveTitle });
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Projets' })).toBeTruthy();
  });

  it('stays, with the interruption told, when the document is reloaded during the save', async () => {
    const { user, say, load, frame } = await refused();
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    load();
    expect(await screen.findByText(t.interrupted)).toBeTruthy();
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    expect(frame.isConnected).toBe(true);
    expect(screen.getByText(t.interrupted)).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: t.leaveTitle })).toBeNull();
    });
    await user.click(screen.getByRole('link', { name: t.backLabel }));
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Projets' })).toBeTruthy();
  });

  it('keeps the editor on screen when the session of the app ends', async () => {
    const { frame, expireSession } = await refused();
    act(() => {
      expireSession();
    });
    expect(frame.isConnected).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain(t.unsaved);
  });

  it('offers to reopen the file when the access has ended, after a question', async () => {
    const { api, say, user } = await refused();
    say('App_TokenExpired');
    expect(await screen.findByText(t.expired)).toBeTruthy();
    // Retiré avant son échéance : aucun autre jeton n'est demandé.
    expect(api.openDriveEditor).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: t.copy })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t.reopen }));
    await user.click(await screen.findByRole('button', { name: t.leave }));
    await waitFor(() => {
      expect(posted).toHaveLength(2);
    });
    expect(screen.queryByText(t.expired)).toBeNull();
  });

  it.each([
    ['AccessRevoked', 'withdrawn', 'reopen'],
    ['AccessDowngraded', 'reduced', 'reopenReading'],
  ] as const)('says what is left when a right is taken back (%s)', async (Reason, text, action) => {
    const { say, user } = await refused();
    say('Session_Closed', { Reason });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(t[text]);
    expect(alert.textContent).toContain(t.withdrawnHelp);
    // Plus de copie : l'éditeur est coupé du document.
    expect(within(alert).queryByRole('button', { name: t.copy })).toBeNull();
    await user.click(within(alert).getByRole('button', { name: t[action] }));
    await waitFor(() => {
      expect(posted).toHaveLength(2);
    });
  });

  it('offers no copy when the access ends with everything stored', async () => {
    const { load, say } = await (openPage(), editor());
    load();
    say('App_TokenExpired');
    const alert = await screen.findByRole('alert');
    expect(
      within(alert)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([t.reopen]);
  });

  it('tells an interruption until it is read, without hiding the refusal', async () => {
    const { load, user } = await refused();
    load();
    await confirmTimeout();
    expect(await screen.findByText(t.interrupted)).toBeTruthy();
    expect(screen.getByText(t.unsaved)).toBeTruthy();
    const understood = screen.getByRole('button', { name: t.understood });
    await user.click(understood);
    expect(screen.queryByText(t.interrupted)).toBeNull();
    expect(screen.getByText(t.unsaved)).toBeTruthy();
    expect(screen.getByRole('button', { name: t.copy })).toBeTruthy();
    // Le focus était dans l'avis : il revient à l'éditeur.
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('IFRAME');
    });
  });

  it('tries to save again on request, and says how it went', async () => {
    const { user, sent, say } = await refused();
    await user.click(screen.getByRole('button', { name: t.retrySave }));
    expect(sent.at(-1)).toMatchObject({
      MessageId: 'Action_Save',
      Values: { DontSaveIfUnmodified: false },
    });
    expect(screen.getByRole('status').textContent).toBe(t.saving);
    await confirmTimeout();
    await waitFor(() => {
      expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(t.retryFailed);
    });
    await user.click(screen.getByRole('button', { name: t.retrySave }));
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('IFRAME');
    });
  });

  it('gives a way forward when the new attempt fails: the copy, then the file opened again', async () => {
    const { user } = await refused();
    expect(screen.queryByRole('button', { name: t.reopen })).toBeNull();
    await user.click(screen.getByRole('button', { name: t.retrySave }));
    await confirmTimeout();
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(t.retryFailed);
    expect(alert.textContent).not.toContain(t.unsavedHelp);
    // Le quota a pu être libéré entre-temps.
    expect(within(alert).getByRole('button', { name: t.retrySave })).toBeTruthy();
    await user.click(within(alert).getByRole('button', { name: t.reopen }));
    expect(posted).toHaveLength(1);
    // Avant la réouverture, « Écraser » serait refusé lui aussi : rien ne le conseille.
    expect(alert.textContent).not.toContain(t.overwriteHelp);
    await user.click(await screen.findByRole('button', { name: t.leave }));
    await waitFor(() => {
      expect(posted).toHaveLength(2);
    });
    const again = await editor();
    again.load();
    again.say('Doc_ModifiedStatus', { Modified: true });
    again.say('Doc_ModifiedStatus', { Modified: false });
    await confirmTimeout();
    expect((await screen.findByRole('alert')).textContent).toContain(t.overwriteHelp);
    expect(t.overwriteHelp).toContain('« Écraser »');
  });

  it('shows that a button is busy', async () => {
    const { user } = await refused();
    for (const name of [t.copy, t.retrySave]) {
      const button = screen.getByRole('button', { name });
      expect(button.className).toContain('aria-disabled:opacity-60');
      await user.click(button);
      expect(button.getAttribute('aria-disabled')).toBe('true');
    }
  });

  it('gives the editor and its frame the words of the app, with the name of the product', async () => {
    openPage();
    const { frame, load, sent } = await editor();
    load();
    const words = sent.find((m) => m.MessageId === 'Error_Messages')?.Values.list;
    expect(words).toEqual([
      { type: 'saveprecondition', msg: t.refused.replace('{{product}}', 'NewGate') },
      { type: 'accessrevoked', msg: t.withdrawn },
      { type: 'accessdowngraded', msg: t.reduced },
    ]);
    expect(t.refused).toContain('{{product}}');
    const button = sent.find((m) => m.MessageId === 'Insert_Button')?.Values.label;
    const help = document.getElementById(frame.getAttribute('aria-describedby') ?? '');
    expect(help?.textContent).toBe(
      `Pour sortir de l'éditeur au clavier : Maj+F6 jusqu'à la barre d'outils, puis Tab jusqu'au bouton « ${String(button)} » (Maj+Tab si le ruban est affiché), puis Entrée.`,
    );
  });

  it('keeps the notice of an interruption short on a small screen, and announces it in full', async () => {
    const { load, user } = await refused();
    load();
    const full = await screen.findByText(t.interrupted);
    const alert = full.closest<HTMLElement>('[role="alert"]');
    if (alert === null) throw new Error('avis sans annonce');
    expect(full.className).toContain('tight:sr-only');
    expect(within(alert).getByText(t.interruptedShort).getAttribute('aria-hidden')).toBe('true');
    const more = within(alert).getByRole('button', { name: t.more });
    expect(document.getElementById(more.getAttribute('aria-controls') ?? '')).toBe(full);
    await user.click(more);
    expect(full.className).not.toContain('sr-only');
    expect(within(alert).queryByText(t.interruptedShort)).toBeNull();
  });

  it('does not take the focus from elsewhere when the alert goes away by itself', async () => {
    const { say } = await refused();
    const back = screen.getByRole('link', { name: t.backLabel });
    back.focus();
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(back);
  });

  it('gives a way out of the editor by keyboard: the alert first, else the bar', async () => {
    const { say } = await refused();
    say('Clicked_Button', { Id: 'newgate-bar' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: t.copy }));
    say('Doc_LastModifiedTime', { LastModifiedTime: '2026-12-13T10:00:09.000Z' });
    say('Clicked_Button', { Id: 'newgate-bar' });
    expect(document.activeElement).toBe(screen.getByRole('link', { name: t.backLabel }));
  });

  it('keeps the rest of the help one click away on a small screen', async () => {
    const { user } = await refused();
    const more = screen.getByRole('button', { name: t.more });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await user.click(more);
    expect(screen.getByRole('button', { name: t.less }).getAttribute('aria-expanded')).toBe('true');
  });

  it('announces the preparation of the copy', async () => {
    const { user } = await refused();
    await user.click(screen.getByRole('button', { name: t.copy }));
    expect(screen.getByRole('status').textContent).toBe(t.copyPreparing);
  });
});

describe('editor page: file still being scanned (D-90)', () => {
  const pendingScan = { ...CLEAN, status: 'pending' as const };
  const pendingFile = (scan: DriveNode['scan'] = pendingScan) => file({ scan });
  const opened = {
    action: `${EDITOR}/browser/abc/cool.html?WOPISrc=http%3A%2F%2Fcore%2Fwopi%2Ffiles%2F${FILE}`,
    accessToken: TOKEN,
    accessTokenTtl: TTL,
  };

  /** Le serveur refuse tant que l'analyse court, puis ouvre. */
  function waiting(verdict: () => DriveNode['scan'], overrides: Partial<ApiClient> = {}) {
    const open = vi.fn(() =>
      verdict()?.status === 'pending'
        ? Promise.reject(new ApiError(409, '/problems/scan-pending'))
        : Promise.resolve(opened),
    );
    const view = openPage({
      openDriveEditor: open,
      getDriveNode: vi.fn((id: string) =>
        Promise.resolve(id === FILE ? pendingFile(verdict()) : folder),
      ),
      ...overrides,
    });
    return { ...view, open };
  }

  it('waits in a status region, with the file name focused, then opens by itself and announces it', async () => {
    fakeTimers();
    let scan: DriveNode['scan'] = pendingScan;
    const { open } = waiting(() => scan);
    expect(await screen.findByText(fr.drive.scan.waitEditor)).toBeTruthy();
    const heading = screen.getByRole('heading', { level: 1, name: 'rapport.docx' });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await axeViolations()).toEqual([]);
    scan = CLEAN;
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    await editorFrame();
    expect(open.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
      '« rapport.docx » : analyse terminée, ouverture.',
    );
  });

  it('says the scan takes longer after 60 s, and offers to wait or go back', async () => {
    fakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    waiting(() => pendingScan);
    await screen.findByText(fr.drive.scan.waitEditor);
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(await screen.findByText(fr.drive.scan.waitLong)).toBeTruthy();
    expect(screen.queryByText(fr.drive.scan.waitEditor)).toBeNull();
    const back = screen.getByRole('link', { name: fr.drive.scan.backToFiles });
    expect(back.getAttribute('href')).toBe(`/drive/${FOLDER}`);
    await user.click(screen.getByRole('button', { name: fr.drive.scan.keepWaiting }));
    expect(await screen.findByText(fr.drive.scan.waitEditor)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(61_000));
    expect(await screen.findByText(fr.drive.scan.waitLong)).toBeTruthy();
  });

  it.each([
    [
      'infected',
      { ...CLEAN, status: 'infected' as const, signature: 'S' },
      fr.drive.scan.blockedInfected,
    ],
    [
      'unscannable',
      { ...CLEAN, status: 'unscannable' as const, reason: 'encrypted' as const },
      fr.drive.scan.blockedUnscannable,
    ],
  ])(
    'shows a clear refusal when the verdict is %s, with no editor',
    async (_name, verdict, text) => {
      fakeTimers();
      let scan: DriveNode['scan'] = pendingScan;
      waiting(() => scan);
      await screen.findByText(fr.drive.scan.waitEditor);
      scan = verdict;
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(text);
      expect(document.querySelector('iframe')).toBeNull();
      expect(screen.getByRole('link', { name: fr.drive.scan.backToFiles })).toBeTruthy();
      expect(await axeViolations()).toEqual([]);
    },
  );

  it.each([
    ['/problems/file-infected', fr.drive.scan.blockedInfected],
    ['/problems/file-unscannable', fr.drive.scan.blockedUnscannable],
  ])('shows a refusal %s straight away', async (type, text) => {
    openPage({ openDriveEditor: vi.fn(() => Promise.reject(new ApiError(409, type))) });
    expect((await screen.findByRole('alert')).textContent).toContain(text);
    expect(screen.getByRole('link', { name: fr.drive.scan.backToFiles })).toBeTruthy();
  });

  it('stops asking after 10 minutes, without changing the message', async () => {
    fakeTimers();
    const { api } = waiting(() => pendingScan);
    await screen.findByText(fr.drive.scan.waitEditor);
    await act(() => vi.advanceTimersByTimeAsync(601_000));
    const calls = vi.mocked(api.getDriveNode).mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(vi.mocked(api.getDriveNode).mock.calls.length).toBe(calls);
  });
});
