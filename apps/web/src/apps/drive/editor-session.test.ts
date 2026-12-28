// Suivi de l'enregistrement (D-86). Les séquences rejouées ici sont celles mesurées sur le vrai
// Collabora : après un refus, il annonce quand même « success: true » puis « Modified: false ».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import {
  ACTIVITY_MS,
  CELL_MS,
  CONFIRM_MS,
  COPY_MS,
  createEditorSession,
  LOAD_MS,
  PROBE_MS,
  REOPEN_MS,
  SILENCE_MS,
  STATE_MS,
  SETTLED_MS,
  UNHEARD_MS,
} from './editor-session.ts';

const EDITOR = 'https://office.newgate.localhost';
const FORCED = { Notify: true, DontTerminateEdit: true, DontSaveIfUnmodified: false };
const SOFT = { ...FORCED, DontSaveIfUnmodified: true };
const at = (second: number) => `2026-12-13T10:00:${String(second).padStart(2, '0')}.000Z`;

const HOUR = 3_600_000;

/** Canal entre onglets, simulé : les autres onglets reçoivent, pas l'émetteur. */
class FakeChannel {
  static all: FakeChannel[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  constructor(readonly name: string) {
    FakeChannel.all.push(this);
  }
  postMessage(data: unknown) {
    for (const c of FakeChannel.all) {
      if (c !== this && !c.closed && c.name === this.name) c.onmessage?.({ data });
    }
  }
  close() {
    this.closed = true;
  }
}

const opened: { stop: () => void }[] = [];
let files = 0;
interface Setup {
  renew?: () => Promise<{ accessToken: string; accessTokenTtl: number }>;
  /** Temps restant avant l'échéance du jeton. */
  expiresIn?: number;
  fileId?: string;
  /** Le dernier enregistrement du document a été refusé, chez quelqu'un d'autre peut-être. */
  refusedSave?: boolean;
  /** Le serveur de l'appli répond-il ? */
  reachable?: () => Promise<boolean>;
}

function open(setup: Setup = {}) {
  const renew =
    setup.renew ??
    (() => Promise.resolve({ accessToken: 'jeton-2', accessTokenTtl: Date.now() + 8 * HOUR }));
  const sent: { id: string; values: Record<string, unknown>; target: string }[] = [];
  const frame = {
    postMessage: (data: string, target: string) => {
      const message = JSON.parse(data) as { MessageId: string; Values: Record<string, unknown> };
      sent.push({ id: message.MessageId, values: message.Values, target });
    },
  } as unknown as Window;
  const renewToken = vi.fn(renew);
  const session = createEditorSession({
    fileId: setup.fileId ?? `fichier-${String((files += 1))}`,
    editorOrigin: EDITOR,
    accessTokenTtl: Date.now() + (setup.expiresIn ?? 8 * HOUR),
    labels: {
      exit: 'Barre NewGate',
      refused: 'Refusé, voir le bandeau',
      withdrawn: 'Accès retiré',
      reduced: 'Lecture seule',
    },
    refusedSave: setup.refusedSave ?? false,
    frame: () => frame,
    renewToken,
    reachable: setup.reachable ?? (() => Promise.resolve(true)),
  });
  session.start();
  opened.push(session);
  const raw = (data: unknown, from: { origin?: string; source?: unknown } = {}) => {
    const event = new MessageEvent('message', { data, origin: from.origin ?? EDITOR });
    Object.defineProperty(event, 'source', { value: 'source' in from ? from.source : frame });
    window.dispatchEvent(event);
  };
  const say = (id: string, values: object = {}, from = {}) => {
    raw(JSON.stringify({ MessageId: id, SendTime: 1, Values: values }), from);
  };
  const saves = () => sent.filter((m) => m.id === 'Action_Save').map((m) => m.values);
  return {
    session,
    sent,
    saves,
    /** Reconnexion : le document n'a pas quitté l'éditeur (mesuré : aucun Frame_Ready). */
    reconnect: () => {
      say('App_LoadingStatus', { Status: 'Document_Loaded' });
    },
    say,
    raw,
    renewToken,
    ids: () => sent.map((m) => m.id),
    load: () => {
      say('App_LoadingStatus', { Status: 'Initialized' });
      say('App_LoadingStatus', { Status: 'Frame_Ready' });
      say('Doc_LastModifiedTime', { LastModifiedTime: at(0) });
      say('Action_Load_Resp', { success: true, result: '', errorMsg: '' });
      say('App_LoadingStatus', { Status: 'Document_Loaded' });
      say('Doc_ModifiedStatus', { Modified: false });
    },
    modify: () => {
      say('Doc_ModifiedStatus', { Modified: true });
    },
    /** Enregistré dans Collabora, pas encore dans NewGate. */
    savedLocally: () => {
      say('Doc_ModifiedStatus', { Modified: false });
    },
    stored: (second: number) => {
      say('Doc_LastModifiedTime', { LastModifiedTime: at(second) });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeChannel.all = [];
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});
afterEach(() => {
  for (const session of opened.splice(0)) session.stop();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  vi.useRealTimers();
});

describe('editor messages', () => {
  it('answers the editor at its exact origin, never *', () => {
    const { say, sent } = open();
    say('App_LoadingStatus', { Status: 'Frame_Ready' });
    expect(sent).toEqual([{ id: 'Host_PostmessageReady', values: {}, target: EDITOR }]);
  });

  it('ignores another origin, another window and unreadable messages', () => {
    const { say, raw, sent, session, load } = open();
    load();
    sent.length = 0;
    const frameReady = { Status: 'Frame_Ready' };
    say('App_LoadingStatus', frameReady, { origin: 'https://evil.example' });
    say('App_LoadingStatus', frameReady, { origin: 'null' });
    say('App_LoadingStatus', frameReady, { source: window });
    say('App_LoadingStatus', frameReady, { source: null });
    say('Doc_ModifiedStatus', { Modified: true }, { origin: `${EDITOR}.evil.example` });
    for (const data of ['{', '3', 'null', '[]', '{"MessageId":3}', null, undefined, 12]) raw(data);
    expect(sent).toEqual([]);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('stops listening once stopped', () => {
    const { session, say, sent } = open();
    session.stop();
    say('App_LoadingStatus', { Status: 'Frame_Ready' });
    expect(sent).toEqual([]);
  });
});

describe('silent editor', () => {
  it('says so after 30 s without any message, and takes it back if it answers at last', () => {
    const { session, say } = open();
    vi.advanceTimersByTime(SILENCE_MS - 1);
    expect(session.getState().phase).toBe('loading');
    vi.advanceTimersByTime(1);
    expect(session.getState().phase).toBe('silent');
    say('App_LoadingStatus', { Status: 'Initialized' });
    expect(session.getState().phase).toBe('loading');
  });

  it('does not count the opening of a long document as silence', () => {
    const { session, say } = open();
    say('App_LoadingStatus', { Status: 'Initialized' });
    vi.advanceTimersByTime(LOAD_MS - 1);
    expect(session.getState().phase).toBe('loading');
    vi.advanceTimersByTime(1);
    expect(session.getState().phase).toBe('silent');
    say('App_LoadingStatus', { Status: 'Document_Loaded' });
    expect(session.getState().phase).toBe('ready');
  });

  it('reports a document that the editor could not open', () => {
    const { session, say } = open();
    say('App_LoadingStatus', { Status: 'Initialized' });
    say('Action_Load_Resp', { success: false, result: '', errorMsg: 'x' });
    expect(session.getState().phase).toBe('failed');
  });
});

describe('saving', () => {
  it('never alerts for an open, saved or unmodified document', () => {
    const { session, load, modify, savedLocally, stored } = open();
    load();
    vi.advanceTimersByTime(10 * 60_000);
    expect(session.getState()).toMatchObject({ phase: 'ready', unsaved: false, alert: null });
    modify();
    savedLocally();
    stored(5);
    vi.advanceTimersByTime(10 * 60_000);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('does not believe the editor: only a newer date proves the save', () => {
    const { session, load, modify, savedLocally, say, stored } = open();
    load();
    modify();
    expect(session.getState()).toMatchObject({ unsaved: true, alert: null });
    say('Action_Save_Resp', { success: true });
    savedLocally();
    expect(session.getState()).toMatchObject({ unsaved: true, alert: null });
    stored(0);
    expect(session.getState().unsaved).toBe(true);
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
  });

  it('keeps the alert while nothing is stored, and drops it once a save succeeds', () => {
    const { session, load, modify, savedLocally, stored } = open();
    load();
    modify();
    savedLocally();
    vi.advanceTimersByTime(CONFIRM_MS);
    modify();
    savedLocally();
    expect(session.getState().alert).toBe('unsaved');
    stored(9);
    stored(10);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('stays unsaved when the text changed during the save', () => {
    const { session, load, modify, savedLocally, stored } = open();
    load();
    modify();
    savedLocally();
    modify();
    stored(3);
    expect(session.getState()).toMatchObject({ unsaved: true, alert: null });
  });

  it('asks for one more save when two saves crossed: the date could be that of the first', () => {
    const { session, sent, load, modify, savedLocally, stored } = open();
    load();
    modify();
    savedLocally();
    modify();
    savedLocally();
    sent.length = 0;
    stored(3);
    expect(session.getState().unsaved).toBe(true);
    expect(sent).toEqual([
      {
        id: 'Action_Save',
        values: { Notify: true, DontTerminateEdit: true, DontSaveIfUnmodified: false },
        target: EDITOR,
      },
    ]);
    stored(4);
    expect(session.getState().unsaved).toBe(false);
  });

  it('checks an editor that dies without a word while the text is modified', () => {
    const { session, saves, load, modify } = open();
    load();
    modify();
    vi.advanceTimersByTime(PROBE_MS);
    expect(saves()).toEqual([SOFT]);
    expect(session.getState().alert).toBeNull();
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(session.getState().alert).toBe('unsaved');
  });

  describe('document read again by the editor (Frame_Ready)', () => {
    it('says so, saves again, and does not believe the date it is loaded with', () => {
      const { session, ids, saves, say, modify, stored, load } = open();
      load();
      modify();
      // « Abandonner » : le fichier a changé ailleurs, donc sa date est plus récente (mesuré).
      say('App_LoadingStatus', { Status: 'Frame_Ready' });
      stored(7);
      expect(session.getState()).toMatchObject({ unsaved: true, interrupted: true });
      expect(saves()).toEqual([]);
      say('App_LoadingStatus', { Status: 'Document_Loaded' });
      expect(ids().filter((id) => id === 'Host_PostmessageReady')).toHaveLength(2);
      expect(saves()).toEqual([FORCED]);
      stored(8);
      expect(session.getState()).toMatchObject({ unsaved: false, alert: null, interrupted: true });
      session.dismiss();
      expect(session.getState().interrupted).toBe(false);
    });

    it('stays unsaved, with the copy, when nothing is stored after it', () => {
      const { session, load, modify, savedLocally } = open();
      load();
      modify();
      savedLocally();
      vi.advanceTimersByTime(CONFIRM_MS);
      load();
      vi.advanceTimersByTime(CONFIRM_MS);
      expect(session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
      session.dismiss();
      expect(session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
    });

    it('never hides a later refusal', () => {
      const { session, load, modify, savedLocally, stored } = open();
      load();
      modify();
      load();
      stored(4);
      expect(session.getState()).toMatchObject({ unsaved: false, interrupted: true });
      modify();
      savedLocally();
      vi.advanceTimersByTime(CONFIRM_MS);
      const refused = { unsaved: true, alert: 'unsaved' };
      expect(session.getState()).toMatchObject({ ...refused, interrupted: true });
      session.dismiss();
      expect(session.getState()).toMatchObject({ ...refused, interrupted: false });
    });

    it('still probes a dead editor', () => {
      const { session, load, modify, stored } = open();
      load();
      modify();
      load();
      stored(4);
      modify();
      vi.advanceTimersByTime(PROBE_MS + CONFIRM_MS);
      expect(session.getState().alert).toBe('unsaved');
    });
  });

  it('drops the alert of a text stored while the computer slept, once reconnected', () => {
    const { session, load, modify, reconnect, saves, stored } = open();
    load();
    modify();
    vi.advanceTimersByTime(PROBE_MS + CONFIRM_MS);
    expect(session.getState().alert).toBe('unsaved');
    reconnect();
    expect(saves().at(-1)).toEqual(FORCED);
    stored(6);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null, interrupted: false });
  });

  it('reports a session closed before the save, and only then', () => {
    const { session, say, load, modify } = open();
    load();
    say('Session_Closed', { Reason: 'DocumentIdle' });
    expect(session.getState().interrupted).toBe(false);
    modify();
    say('Session_Closed', { Reason: 'ShuttingDown' });
    say('Doc_ModifiedStatus', { Modified: false });
    expect(session.getState()).toMatchObject({ unsaved: true, interrupted: true });
  });

  it('saves when the page is hidden: Safari on iOS asks nothing before closing a tab', () => {
    const { load, modify, savedLocally, saves } = open();
    const hide = (state: string) => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state as 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    };
    load();
    hide('hidden');
    expect(saves()).toEqual([]);
    modify();
    hide('visible');
    expect(saves()).toEqual([]);
    hide('hidden');
    expect(saves()).toEqual([SOFT]);
    savedLocally();
    hide('hidden');
    expect(saves().at(-1)).toEqual(FORCED);
    vi.restoreAllMocks();
  });

  it('puts the open cell in the document when the page is hidden, on a touch screen only', () => {
    const inCell = { content: JSON.stringify({ 'text/html': '<p>12 rue</p>' }) };
    const hide = () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    };
    for (const touch of [false, true]) {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: touch && query === '(pointer: coarse)',
      }));
      const { session, load, say, sent, saves } = open();
      load();
      say('Doc_PartChanged', { DocType: 'spreadsheet' });
      say('Action_Copy_Resp', inCell);
      expect(session.mayLose()).toBe(true);
      hide();
      expect(sent.filter((m) => m.id === 'Send_UNO_Command')).toHaveLength(touch ? 1 : 0);
      expect(saves()).toEqual(touch ? [{ ...SOFT, DontTerminateEdit: false }] : []);
      session.stop();
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('saves again on request, even a text the editor believes stored', () => {
    const { session, load, modify, savedLocally, saves, stored } = open();
    load();
    modify();
    savedLocally();
    vi.advanceTimersByTime(CONFIRM_MS);
    session.retrySave();
    expect(saves()).toEqual([FORCED]);
    expect(session.getState().saving).toBe(true);
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(session.getState()).toMatchObject({ saving: false, alert: 'unsaved' });
    session.retrySave();
    stored(9);
    expect(session.getState()).toMatchObject({ saving: false, unsaved: false, alert: null });
  });
});

describe('another tab on the same document', () => {
  const refuse = (tab: ReturnType<typeof open>) => {
    tab.load();
    tab.modify();
    tab.savedLocally();
    vi.advanceTimersByTime(CONFIRM_MS);
  };

  it('remembers that the new attempt failed, until a save succeeds', () => {
    const tab = open();
    tab.load();
    refuse(tab);
    expect(tab.session.getState().retryFailed).toBe(false);
    tab.session.retrySave();
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(tab.session.getState()).toMatchObject({ saving: false, retryFailed: true });
    tab.session.retrySave();
    tab.say('Action_Save_Resp', { success: false, result: 'failed' });
    expect(tab.session.getState()).toMatchObject({ saving: false, retryFailed: true });
    tab.stored(9);
    expect(tab.session.getState()).toMatchObject({ alert: null, retryFailed: false });
  });

  it('tries again on opening when core says the last save was refused (O6)', () => {
    const tab = open({ refusedSave: true });
    tab.load();
    expect(tab.session.getState()).toMatchObject({ unsaved: true, interrupted: false });
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(tab.session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
    const other = open({ refusedSave: true });
    other.load();
    other.stored(9);
    expect(other.session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('tells a tab opened after a refusal that the text it shows is not stored', () => {
    const fileId = 'partagé';
    const first = open({ fileId });
    refuse(first);
    const second = open({ fileId });
    second.load();
    expect(second.session.getState()).toMatchObject({ unsaved: true, alert: null });
    expect(second.saves()).toEqual([FORCED]);
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(second.session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
  });

  it('tells the tabs already open when a save is refused', () => {
    const fileId = 'partagé';
    const second = open({ fileId });
    second.load();
    refuse(open({ fileId }));
    expect(second.session.getState().unsaved).toBe(true);
    second.stored(5);
    expect(second.session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('leaves the tabs of another file alone, and never clears an alert', () => {
    const first = open({ fileId: 'a' });
    refuse(first);
    const other = open({ fileId: 'b' });
    other.load();
    expect(other.session.getState().unsaved).toBe(false);
    const peer = open({ fileId: 'a' });
    peer.load();
    peer.stored(9);
    for (const data of [null, 3, 'saved', 'stored', { unsaved: false }, '']) {
      new FakeChannel('newgate-office-a').postMessage(data);
    }
    expect(first.session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
  });

  it('remembers a text left unsaved when the same file is opened again', () => {
    const first = open({ fileId: 'quitté' });
    refuse(first);
    first.session.stop();
    const again = open({ fileId: 'quitté' });
    again.load();
    expect(again.session.getState().unsaved).toBe(true);
    expect(again.saves()).toEqual([FORCED]);
    again.stored(5);
    again.session.stop();
    const last = open({ fileId: 'quitté' });
    last.load();
    expect(last.session.getState().unsaved).toBe(false);
  });

  it('works without BroadcastChannel', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const { session, load } = open();
    load();
    expect(session.getState().phase).toBe('ready');
  });
});

describe('browser that refuses its means', () => {
  const refuse = () => {
    throw new DOMException('refusé', 'SecurityError');
  };
  const expectTold = (tab: ReturnType<typeof open>) => {
    tab.modify();
    expect(tab.session.getState().unsaved).toBe(true);
    vi.advanceTimersByTime(PROBE_MS);
    expect(tab.saves()).toEqual([SOFT]);
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(tab.session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('still tells an unsaved text when the storage is refused', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(refuse);
    const tab = open();
    tab.load();
    // Un stockage muet ne veut pas dire « non enregistré ».
    expect(tab.session.getState().unsaved).toBe(false);
    expectTold(tab);
  });

  it('opens the document when the storage refuses only the reading', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const tab = open();
    const onError = vi.fn((event: ErrorEvent) => {
      event.preventDefault();
    });
    window.addEventListener('error', onError);
    tab.load();
    window.removeEventListener('error', onError);
    expect(onError).not.toHaveBeenCalled();
    expect(tab.session.getState()).toMatchObject({ phase: 'ready', unsaved: false });
    expectTold(tab);
  });

  it('still tells it, and answers the one who leaves, when the channel fails later', async () => {
    const tab = open();
    tab.load();
    vi.spyOn(FakeChannel.prototype, 'postMessage').mockImplementation(refuse);
    tab.modify();
    const left = tab.session.flush();
    await vi.advanceTimersByTimeAsync(CONFIRM_MS);
    await expect(left).resolves.toBe(false);
    expect(tab.session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
    expect(() => FakeChannel.all[0]?.onmessage?.({ data: 'opened' })).not.toThrow();
  });

  it('still tells it when the storage stops working later', () => {
    const tab = open();
    tab.load();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(refuse);
    expectTold(tab);
  });

  it('still tells it when the channel between tabs is refused', () => {
    vi.stubGlobal('BroadcastChannel', function () {
      refuse();
    });
    const tab = open();
    tab.load();
    expectTold(tab);
  });
});

describe('way out of the editor by keyboard', () => {
  it('gives the editor the words for a refused save, in the language of the app', () => {
    const { sent, load } = open();
    load();
    expect(sent.find((m) => m.id === 'Error_Messages')?.values).toEqual({
      list: [
        { type: 'saveprecondition', msg: 'Refusé, voir le bandeau' },
        { type: 'accessrevoked', msg: 'Accès retiré' },
        { type: 'accessdowngraded', msg: 'Lecture seule' },
      ],
    });
  });

  it('hides the help entries that open outside sites, or that the allow-list keeps closed', () => {
    const { load, sent } = open();
    load();
    expect(sent.filter((m) => m.id === 'Hide_Button').map((m) => m.values.id)).toEqual([
      'forum',
      'report-an-issue',
      'latestupdates',
      'feedback',
      'server-audit',
    ]);
  });

  it('hides the same entries from the menus of the compact display, where they are menu items', () => {
    const { load, sent } = open();
    load();
    expect(sent.filter((m) => m.id === 'Hide_Menu_Item').map((m) => m.values.id)).toEqual([
      'forum',
      'report-an-issue',
      'latestupdates',
      'feedback',
      'serveraudit',
    ]);
  });

  it('draws the way out in dark on white, at an address the compact display can encode again', () => {
    const { load, sent } = open();
    load();
    const url = String(sent.find((m) => m.id === 'Insert_Button')?.values.imgurl);
    // Le ruban prend l'adresse telle quelle, l'affichage compact la passe dans encodeURI.
    expect(encodeURI(url)).toBe(url);
    const icon = atob(url.replace('data:image/svg+xml;base64,', ''));
    expect(icon).toContain('fill="#fff"');
    expect(icon).toContain('stroke="#333"');
  });

  it('adds a button to the toolbar of the editor, which calls the app back', () => {
    const { session, say, sent, load } = open();
    const onExit = vi.fn();
    session.onExit(onExit);
    load();
    const button = sent.find((m) => m.id === 'Insert_Button');
    expect(button?.values).toMatchObject({
      id: 'newgate-bar',
      label: 'Barre NewGate',
      insertBefore: 'save',
    });
    expect(button?.values.imgurl).toMatch(/^data:image\/svg\+xml;base64,/);
    say('Clicked_Button', { Id: 'autre' });
    expect(onExit).not.toHaveBeenCalled();
    say('Clicked_Button', { Id: 'newgate-bar' });
    expect(onExit).toHaveBeenCalledTimes(1);
  });
});

describe('leaving', () => {
  it('leaves at once a document that has nothing to save', async () => {
    const { session, say, sent, load } = open();
    load();
    sent.length = 0;
    const left = session.flush();
    // Valide aussi la cellule en cours de saisie d'un tableur.
    expect(sent.map((m) => m.values)).toEqual([
      { Notify: true, DontTerminateEdit: false, DontSaveIfUnmodified: true },
    ]);
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    await expect(left).resolves.toBe(true);
    expect(session.getState().alert).toBeNull();
  });

  it('does not hold back an unmodified document when the editor is gone', async () => {
    const { session, load } = open();
    load();
    const left = session.flush();
    await vi.advanceTimersByTimeAsync(SETTLED_MS);
    await expect(left).resolves.toBe(true);
  });

  it('leaves before the editor is ready: nothing could be typed', async () => {
    const { session, sent } = open();
    await expect(session.flush()).resolves.toBe(true);
    expect(sent).toEqual([]);
  });

  it('waits until the last text is stored', async () => {
    const { session, say, load, modify, savedLocally, stored } = open();
    load();
    modify();
    const done = vi.fn();
    const left = session.flush().then(done);
    say('Action_Save_Resp', { success: true });
    savedLocally();
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).not.toHaveBeenCalled();
    stored(6);
    await left;
    expect(done).toHaveBeenCalledWith(true);
  });

  it('counts a text typed so late that the editor had not reported it yet', async () => {
    const { session, say, load } = open();
    load();
    const left = session.flush();
    say('Action_Save_Resp', { success: true });
    await vi.advanceTimersByTimeAsync(CONFIRM_MS);
    await expect(left).resolves.toBe(false);
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'unsaved' });
  });

  it('refuses to leave when the save is refused', async () => {
    const { session, say, load, modify, savedLocally } = open();
    load();
    modify();
    const left = session.flush();
    say('Action_Save_Resp', { success: true });
    savedLocally();
    await vi.advanceTimersByTimeAsync(CONFIRM_MS);
    await expect(left).resolves.toBe(false);
  });

  it('forces the save when leaving after a refusal', async () => {
    const { session, load, modify, savedLocally, saves, stored } = open();
    load();
    modify();
    savedLocally();
    vi.advanceTimersByTime(CONFIRM_MS);
    const left = session.flush();
    expect(saves()).toEqual([{ ...FORCED, DontTerminateEdit: false }]);
    stored(4);
    await expect(left).resolves.toBe(true);
  });

  it('is not misled by « unmodified » after a refused save', async () => {
    const { session, say, load, modify, savedLocally } = open();
    load();
    modify();
    savedLocally();
    const left = session.flush();
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    await vi.advanceTimersByTimeAsync(CONFIRM_MS);
    await expect(left).resolves.toBe(false);
  });

  it('alerts at once when the editor itself reports a failure', async () => {
    const { session, say, load, modify } = open();
    load();
    modify();
    const left = session.flush();
    say('Action_Save_Resp', { success: false, result: 'x', errorMsg: 'y' });
    await expect(left).resolves.toBe(false);
    expect(session.getState().alert).toBe('unsaved');
  });

  it('saves again when the editor judged the save before taking the cell, and once only', async () => {
    const { session, say, load, modify, savedLocally, saves, stored } = open();
    load();
    say('Doc_PartChanged', { Part: 1, PartCount: 1, DocType: 'spreadsheet' });
    const left = session.flush();
    vi.advanceTimersByTime(CELL_MS);
    // Séquence mesurée : la cellule validée modifie le document, mais l'enregistrement était jugé.
    modify();
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    expect(saves()).toHaveLength(2);
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    expect(saves()).toHaveLength(2);
    savedLocally();
    stored(4);
    await expect(left).resolves.toBe(true);
  });

  it('asks only once when leaving twice', () => {
    const { session, ids, load, modify } = open();
    load();
    modify();
    expect(session.flush()).toBe(session.flush());
    expect(ids().filter((id) => id === 'Action_Save')).toHaveLength(1);
  });
});

describe('text typed but not yet in the document', () => {
  const html = (body: string) =>
    JSON.stringify({ 'text/html': `<body>${body}</body>`, 'text/plain;charset=utf-8': 'x' });
  const CELL = html('<table><td>x</td></table>');
  const TEXT = html('<p>x</p>');
  function openAs(type: 'spreadsheet' | 'text', setup: Setup = {}) {
    const editor = open(setup);
    editor.load();
    editor.say('Doc_PartChanged', { Part: 1, PartCount: 1, DocType: type });
    editor.sent.length = 0;
    /** L'utilisateur vient d'agir dans l'éditeur ; rend les questions que l'appli pose alors. */
    const act = (elapsed = 0.1) => {
      editor.sent.length = 0;
      vi.advanceTimersByTime(ACTIVITY_MS);
      editor.say('Get_User_State_Resp', { State: 'active', Elapsed: elapsed });
      return editor.sent.filter((m) => m.id !== 'Get_User_State');
    };
    return { ...editor, act };
  }

  it('finds the open cell of a spreadsheet, that the editor does not report', () => {
    const { act, say, session } = openAs('spreadsheet');
    expect(act()).toEqual([
      {
        id: 'Action_Copy',
        values: { Mimetype: 'text/html,text/plain;charset=utf-8' },
        target: EDITOR,
      },
    ]);
    say('Action_Copy_Resp', { content: CELL });
    expect(session.mayLose()).toBe(false);
    act();
    say('Action_Copy_Resp', { content: TEXT });
    expect(session.mayLose()).toBe(true);
    expect(session.getState().unsaved).toBe(false);
    act();
    say('Action_Copy_Resp', { content: CELL });
    expect(session.mayLose()).toBe(false);
  });

  it('finds a new comment left open in a text', () => {
    const { act, say, session } = openAs('text');
    expect(act().map((m) => m.id)).toEqual(['Get_Comments']);
    say('Get_Comments_Resp', { Comments: [{ Id: '1' }, { Id: 'new' }] });
    expect(session.mayLose()).toBe(true);
    act();
    say('Get_Comments_Resp', { Comments: [{ Id: '1' }] });
    expect(session.mayLose()).toBe(false);
  });

  it('takes an editor that cannot list its comments for one with a comment open', () => {
    const { act, session } = openAs('text');
    act();
    vi.advanceTimersByTime(ACTIVITY_MS);
    expect(session.mayLose()).toBe(true);
  });

  it('keeps its last answer for a selection too large to be copied', () => {
    const { act, session } = openAs('spreadsheet');
    act();
    vi.advanceTimersByTime(ACTIVITY_MS);
    expect(session.mayLose()).toBe(false);
  });

  it('asks nothing of the document while the user does nothing', () => {
    const { act } = openAs('spreadsheet');
    expect(act(0.1)).toHaveLength(1);
    expect(act(1.1 + ACTIVITY_MS / 1000)).toEqual([]);
  });

  it('counts a text not stored, open or not', () => {
    const { session, modify } = openAs('text');
    expect(session.mayLose()).toBe(false);
    modify();
    expect(session.mayLose()).toBe(true);
  });

  it('does not forget it when the document itself is saved by the probe', () => {
    const { act, say, session, modify, savedLocally, stored } = openAs('spreadsheet');
    modify();
    act();
    say('Action_Copy_Resp', { content: TEXT });
    savedLocally();
    stored(9);
    expect(session.getState().unsaved).toBe(false);
    expect(session.mayLose()).toBe(true);
  });

  it('does not let go a text still open once everything else is stored', async () => {
    const { act, say, session, sent } = openAs('text');
    act();
    say('Get_Comments_Resp', { Comments: [{ Id: 'new' }] });
    const left = session.flush();
    sent.length = 0;
    say('Action_Save_Resp', { success: false, result: 'unmodified' });
    expect(sent.map((m) => m.id)).toEqual(['Get_Comments']);
    say('Get_Comments_Resp', { Comments: [{ Id: 'new' }] });
    await expect(left).resolves.toBe(false);
    expect(session.mayLose()).toBe(true);
  });

  describe('leaving a spreadsheet', () => {
    const ACCEPT = { Command: '.uno:AcceptFormula' };
    const EDIT = { Command: '.uno:SetInputMode' };
    const order = (sent: { id: string; values: Record<string, unknown> }[]) =>
      sent.map((m) => m.values.Command ?? m.id).filter((id) => id !== 'Get_User_State');
    /** « Retour » aussitôt après la frappe : l'appli ne sait pas encore qu'une cellule est ouverte. */
    function leaveOpenCell() {
      const tab = openAs('spreadsheet');
      const left = tab.session.flush();
      expect(order(tab.sent)).toEqual(['Action_Copy']);
      tab.say('Action_Copy_Resp', { content: TEXT });
      expect(order(tab.sent)).toEqual(['Action_Copy', ACCEPT.Command, EDIT.Command, 'Action_Copy']);
      return { ...tab, left };
    }

    it('asks first if a cell is open, then wants a newer date, never « unmodified »', async () => {
      for (const late of [false, true]) {
        const { say, session, left, saves, modify, savedLocally, stored } = leaveOpenCell();
        const done = vi.fn();
        void left.then(done);
        // La cellule se rouvre : aucune fenêtre ne la retenait, elle est validée.
        say('Action_Copy_Resp', { content: TEXT });
        expect(saves()).toEqual([{ ...FORCED, DontTerminateEdit: false }]);
        if (!late) modify();
        say('Action_Save_Resp', { success: false, result: 'unmodified' });
        if (late) modify();
        say('Action_Copy_Resp', { content: CELL });
        await vi.advanceTimersByTimeAsync(100);
        expect(done).not.toHaveBeenCalled();
        expect(session.mayLose()).toBe(true);
        savedLocally();
        stored(9);
        await expect(left).resolves.toBe(true);
        expect(session.mayLose()).toBe(false);
      }
    });

    /** La cellule ne se rouvre pas : chaque nouvel essai voit encore un tableau. */
    async function held(say: (id: string, values: object) => void) {
      say('Action_Copy_Resp', { content: CELL });
      for (let i = 0; i < 2; i += 1) {
        await vi.advanceTimersByTimeAsync(REOPEN_MS);
        say('Action_Copy_Resp', { content: CELL });
      }
    }

    it('asks the user about a wrong formula, held by the correction window', async () => {
      const { say, session, left, saves } = leaveOpenCell();
      await held(say);
      await expect(left).resolves.toBe(false);
      expect(saves()).toEqual([]);
      expect(session.mayLose()).toBe(true);
    });

    it('looks for that window too when the cell was closed before leaving', async () => {
      const { act, say, session, sent } = openAs('spreadsheet');
      act();
      say('Action_Copy_Resp', { content: TEXT });
      act();
      say('Action_Copy_Resp', { content: CELL });
      const left = session.flush();
      say('Action_Copy_Resp', { content: CELL });
      expect(order(sent)).toContain(EDIT.Command);
      await held(say);
      await expect(left).resolves.toBe(false);
    });

    // Mesuré : l'éditeur ignore parfois la demande de rouvrir la cellule, qui reste validée.
    it('asks again to reopen the cell before taking it for a wrong formula', async () => {
      const { say, session, left, saves, sent, savedLocally, stored } = leaveOpenCell();
      const done = vi.fn();
      void left.then(done);
      say('Action_Copy_Resp', { content: CELL });
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(REOPEN_MS);
      expect(done).not.toHaveBeenCalled();
      expect(order(sent)).toEqual([EDIT.Command, 'Action_Copy']);
      say('Action_Copy_Resp', { content: TEXT });
      expect(saves()).toEqual([{ ...FORCED, DontTerminateEdit: false }]);
      savedLocally();
      stored(9);
      await expect(left).resolves.toBe(true);
      expect(session.mayLose()).toBe(false);
    });

    // Le clic sur « Retour » sort du cadre et valide la cellule avant tout examen (mesuré). Sur un
    // classeur déjà enregistré, l'éditeur ne signale alors aucune modification.
    const justActed = { State: 'active', Elapsed: 0.1 };
    const views = (ReadOnly: string) => [
      { ViewId: '3', ReadOnly: ReadOnly === '1' ? '0' : '1', IsCurrentView: false },
      { ViewId: '4', ReadOnly, IsCurrentView: true },
    ];

    it('looks for that window when the click on the way out closed the cell', async () => {
      for (const seen of [true, false]) {
        const { act, say, session, sent, saves } = openAs('spreadsheet');
        say('Views_List', views('0'));
        if (seen) {
          act();
          say('Action_Copy_Resp', { content: TEXT });
        } else vi.advanceTimersByTime(ACTIVITY_MS / 2);
        const left = session.flush();
        if (!seen) say('Get_User_State_Resp', justActed);
        say('Action_Copy_Resp', { content: CELL });
        expect(order(sent)).toContain(EDIT.Command);
        await held(say);
        await expect(left).resolves.toBe(false);
        expect(saves()).toEqual([]);
      }
    });

    it('lets a reader, or a good formula, go without a question', async () => {
      for (const reader of [true, false]) {
        const { say, session, sent } = openAs('spreadsheet');
        say('Views_List', views(reader ? '1' : '0'));
        vi.advanceTimersByTime(ACTIVITY_MS / 2);
        const left = session.flush();
        say('Get_User_State_Resp', justActed);
        say('Action_Copy_Resp', { content: CELL });
        expect(order(sent).includes(EDIT.Command)).toBe(!reader);
        if (!reader) say('Action_Copy_Resp', { content: TEXT });
        say('Action_Save_Resp', { success: false, result: 'unmodified' });
        await expect(left).resolves.toBe(true);
      }
    });

    it('saves at once when the page goes without a question', () => {
      for (const type of ['spreadsheet', 'text'] as const) {
        const { session, sent, saves } = openAs(type);
        session.saveNow();
        expect(order(sent)).toEqual([
          ...(type === 'spreadsheet' ? [ACCEPT.Command] : []),
          'Action_Save',
        ]);
        expect(saves()).toEqual([{ ...SOFT, DontTerminateEdit: false }]);
      }
    });

    it('leaves a stored sheet, or a huge selection, without a question', async () => {
      for (const huge of [false, true]) {
        const { say, session, saves, sent } = openAs('spreadsheet');
        const left = session.flush();
        if (huge) await vi.advanceTimersByTimeAsync(CELL_MS);
        else say('Action_Copy_Resp', { content: CELL });
        expect(order(sent)).not.toContain(EDIT.Command);
        expect(saves()).toEqual([{ ...SOFT, DontTerminateEdit: false }]);
        say('Action_Save_Resp', { success: false, result: 'unmodified' });
        await expect(left).resolves.toBe(true);
      }
    });

    it('does not take a selected picture for a correction window', async () => {
      const { act, say, session } = openAs('spreadsheet');
      act();
      say('Action_Copy_Resp', { content: TEXT });
      act();
      say('Action_Copy_Resp', { content: html('<img src="x">') });
      const left = session.flush();
      say('Action_Copy_Resp', { content: html('<img src="x">') });
      say('Action_Save_Resp', { success: false, result: 'unmodified' });
      await expect(left).resolves.toBe(true);
    });
  });

  // Une cellule tapée puis l'onglet fermé dans la seconde : rien ne la signalait encore (mesuré, perdue).
  describe('what was just done in a spreadsheet', () => {
    /** Ce que rend l'éditeur au sondage suivant, juste après une action. */
    async function poll(tab: ReturnType<typeof openAs>, elapsed = 0.05) {
      await vi.advanceTimersByTimeAsync(STATE_MS);
      tab.say('Get_User_State_Resp', { State: 'active', Elapsed: elapsed });
    }

    it('holds the tab from the action until a later copy answers', async () => {
      const tab = openAs('spreadsheet');
      await poll(tab);
      expect(tab.sent.filter((m) => m.id === 'Action_Copy')).toHaveLength(1);
      expect(tab.session.mayLose()).toBe(true);
      tab.say('Action_Copy_Resp', { content: CELL });
      expect(tab.session.mayLose()).toBe(false);
    });

    it('says that a cell being typed is lost when the right is withdrawn', async () => {
      const tab = openAs('spreadsheet');
      await poll(tab);
      tab.say('Action_Copy_Resp', { content: TEXT });
      expect(tab.session.getState().unsaved).toBe(false);
      tab.say('Session_Closed', { Reason: 'AccessRevoked' });
      expect(tab.session.getState()).toMatchObject({ alert: 'withdrawn', unsaved: true });
    });

    it('asks the editor four times a second, and its server once a second at most', async () => {
      const tab = openAs('spreadsheet');
      for (let i = 0; i < 8; i += 1) {
        await poll(tab);
        if (tab.sent.at(-1)?.id === 'Action_Copy') tab.say('Action_Copy_Resp', { content: TEXT });
      }
      expect(tab.sent.filter((m) => m.id === 'Get_User_State').length).toBeGreaterThanOrEqual(8);
      expect(tab.sent.filter((m) => m.id === 'Action_Copy')).toHaveLength(2);
    });

    it('does not hold the tab for a huge selection, that is never copied', async () => {
      const tab = openAs('spreadsheet');
      await poll(tab);
      expect(tab.session.mayLose()).toBe(true);
      await vi.advanceTimersByTimeAsync(ACTIVITY_MS + STATE_MS);
      expect(tab.session.mayLose()).toBe(false);
    });

    it('does not take a slow answer in a text for an open comment', async () => {
      const tab = openAs('text');
      await poll(tab);
      expect(tab.sent.map((m) => m.id)).toContain('Get_Comments');
      await vi.advanceTimersByTimeAsync(2 * STATE_MS);
      expect(tab.session.mayLose()).toBe(false);
      tab.say('Get_Comments_Resp', { Comments: [] });
      expect(tab.session.mayLose()).toBe(false);
    });

    // La copie de sonde est partie juste avant la coupure : sa réponse n'arrivera jamais.
    it('looks again for the open cell when the editor comes back', async () => {
      const tab = openAs('spreadsheet', { reachable: () => Promise.resolve(false) });
      await poll(tab);
      await vi.advanceTimersByTimeAsync(UNHEARD_MS + ACTIVITY_MS);
      expect(tab.session.mayLose()).toBe(true);
      tab.sent.length = 0;
      tab.say('App_LoadingStatus', { Status: 'Document_Loaded' });
      expect(tab.sent.map((m) => m.id)).toContain('Action_Copy');
      expect(tab.session.mayLose()).toBe(true);
      tab.say('Action_Copy_Resp', { content: TEXT });
      expect(tab.session.mayLose()).toBe(true);
    });

    it('tells the page when the copy lets the tab go', async () => {
      const tab = openAs('spreadsheet');
      await poll(tab);
      const told = vi.fn();
      tab.session.subscribe(told);
      tab.say('Action_Copy_Resp', { content: CELL });
      expect(tab.session.mayLose()).toBe(false);
      expect(told).toHaveBeenCalled();
    });

    it('leaves a sheet nobody touched without a question', async () => {
      const tab = openAs('spreadsheet');
      await poll(tab, 30);
      await vi.advanceTimersByTimeAsync(2 * ACTIVITY_MS);
      expect(tab.sent.filter((m) => m.id === 'Action_Copy')).toHaveLength(0);
      expect(tab.session.mayLose()).toBe(false);
    });
  });

  describe('server that no longer answers', () => {
    it('asks when the user acted and the server has said nothing for a while', async () => {
      const { act, say, session, sent } = openAs('text', {
        reachable: () => Promise.resolve(false),
      });
      act();
      say('Get_Comments_Resp', { Comments: [] });
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(ACTIVITY_MS);
      // Une question que seul le serveur peut satisfaire, sans effet sur le document.
      expect(sent.map((m) => m.id)).toContain('Action_Copy');
      expect(session.mayLose()).toBe(false);
      await vi.advanceTimersByTimeAsync(UNHEARD_MS);
      expect(session.mayLose()).toBe(true);
      expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
      const left = session.flush();
      await vi.advanceTimersByTimeAsync(SETTLED_MS);
      await expect(left).resolves.toBe(false);
      // Le réseau revient : la question en attente doit se lever d'elle-même.
      const told = vi.fn();
      session.subscribe(told);
      say('Action_Copy_Resp', { content: TEXT });
      expect(session.mayLose()).toBe(false);
      expect(told).toHaveBeenCalled();
    });

    it('raises nothing on a slow network, nor while the user only reads', async () => {
      const { act, say, session } = openAs('text');
      act();
      say('Get_Comments_Resp', { Comments: [] });
      await vi.advanceTimersByTimeAsync(UNHEARD_MS - 2 * ACTIVITY_MS);
      say('Action_Copy_Resp', { content: TEXT });
      for (let i = 0; i < 10; i += 1) {
        act(2 + i);
        say('Get_Comments_Resp', { Comments: [] });
      }
      await vi.advanceTimersByTimeAsync(10 * UNHEARD_MS);
      expect(session.mayLose()).toBe(false);
    });

    // Mesuré : une très grande sélection, de cellules ou de texte (300 Ko), n'est jamais copiée.
    it('tells a huge selection, never copied, from a cut network', async () => {
      for (const type of ['spreadsheet', 'text'] as const) {
        for (const up of [true, false]) {
          const tab = open({ reachable: () => Promise.resolve(up) });
          tab.load();
          tab.say('Doc_PartChanged', { DocType: type });
          vi.advanceTimersByTime(ACTIVITY_MS);
          tab.say('Get_User_State_Resp', { State: 'active', Elapsed: 0.1 });
          if (type === 'text') tab.say('Get_Comments_Resp', { Comments: [] });
          await vi.advanceTimersByTimeAsync(UNHEARD_MS + ACTIVITY_MS);
          expect(tab.session.mayLose()).toBe(!up);
          // Une seule copie de sonde : chacune coûte au serveur toute la sélection.
          const copies = tab.sent.filter((m) => m.id === 'Action_Copy').length;
          expect(copies).toBe(up ? 1 : 2);
        }
      }
    });

    it('still sees what is typed after the clock went back', () => {
      const { act } = openAs('spreadsheet');
      expect(act()).toHaveLength(1);
      vi.setSystemTime(Date.now() - HOUR);
      expect(act()).toHaveLength(1);
    });
  });

  it('says that it may be lost when the editor starts again', () => {
    const { act, say, session } = openAs('spreadsheet');
    act();
    say('Action_Copy_Resp', { content: TEXT });
    say('App_LoadingStatus', { Status: 'Frame_Ready' });
    expect(session.getState().interrupted).toBe(true);
    expect(session.mayLose()).toBe(false);
  });
});

describe('token refused by the server', () => {
  it('renews a token that has reached its end, once, and the pending save goes through', async () => {
    const tab = open({ expiresIn: 4 * 60_000 });
    const { session, say, sent, load, modify, savedLocally, stored, renewToken } = tab;
    load();
    modify();
    savedLocally();
    sent.length = 0;
    for (let i = 0; i < 5; i += 1) say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([
      {
        id: 'Reset_Access_Token',
        values: { token: 'jeton-2', ttl: expect.stringMatching(/^\d{13}$/) as string },
        target: EDITOR,
      },
    ]);
    await vi.advanceTimersByTimeAsync(CONFIRM_MS - 1);
    stored(8);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
    // Le nouveau jeton a sa propre échéance : retiré aussitôt, il n'est pas remplacé.
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewToken).toHaveBeenCalledTimes(1);
    expect(session.getState().alert).toBe('expired');
  });

  it('never asks for another one before the end: the access was withdrawn', async () => {
    const tab = open({ expiresIn: 6 * 60_000 });
    const { session, say, load, modify, savedLocally, renewToken } = tab;
    load();
    modify();
    savedLocally();
    say('App_TokenExpired');
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'expired' });
    await vi.advanceTimersByTimeAsync(CONFIRM_MS * 2);
    say('App_TokenExpired');
    expect(session.getState().alert).toBe('expired');
    expect(renewToken).not.toHaveBeenCalled();
  });

  it('never asks twice within an hour, even with a clock far ahead', async () => {
    // Horloge du poste en avance : tout jeton y paraît déjà expiré.
    const { session, say, load, renewToken } = open({
      expiresIn: -HOUR,
      renew: () => Promise.resolve({ accessToken: 'jeton-2', accessTokenTtl: Date.now() - HOUR }),
    });
    load();
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(HOUR);
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(HOUR - 1);
    expect(renewToken).toHaveBeenCalledTimes(2);
    expect(session.getState().alert).toBeNull();
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(renewToken).toHaveBeenCalledTimes(2);
    expect(session.getState().alert).toBe('expired');
  });

  it('says that the access is gone when the server refuses a new one', async () => {
    const { session, say, load, modify, savedLocally } = open({
      expiresIn: 0,
      renew: () => Promise.reject(new ApiError(404, '/problems/not-found')),
    });
    load();
    modify();
    savedLocally();
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'expired' });
  });

  it('says it too when the editor closes the session for that reason', () => {
    const { session, say, load } = open();
    load();
    say('Session_Closed', { Reason: 'AccessRevoked' });
    expect(session.getState()).toMatchObject({ alert: 'withdrawn', interrupted: false });
  });

  it.each([
    ['AccessRevoked', 'withdrawn'],
    ['AccessDowngraded', 'reduced'],
  ])(
    'tells who was leaving that a text is lost, then holds nobody back: nothing can be saved any more (%s)',
    async (Reason, alert) => {
      const { session, say, load, modify, savedLocally } = open();
      load();
      modify();
      savedLocally();
      vi.advanceTimersByTime(CONFIRM_MS);
      expect(session.getState().alert).toBe('unsaved');
      const leaving = session.flush();
      say('Session_Closed', { Reason });
      // Le dernier mot : ni un refus tardif, ni une date venue d'ailleurs ne l'effacent.
      expect(session.getState()).toMatchObject({ alert, unsaved: true });
      say('Action_Save_Resp', { success: false, cmd: 'storage', result: 'saveprecondition' });
      say('Doc_LastModifiedTime', { LastModifiedTime: '2030-01-01T00:00:00.000Z' });
      say('App_TokenExpired');
      expect(session.getState().alert).toBe(alert);
      expect(session.mayLose()).toBe(false);
      // Le départ demandé avant la coupure s'arrête, pour que l'avis soit lu ; le suivant passe.
      expect(await leaving).toBe(false);
      expect(await session.flush()).toBe(true);
    },
  );

  it('does not call a network failure an expired access', async () => {
    const { session, say, load, modify } = open({
      expiresIn: 0,
      renew: () => Promise.reject(new ApiError(0, '/problems/network')),
    });
    load();
    modify();
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState().alert).toBe('unsaved');
  });
});

describe('copy of the open document', () => {
  it('asks the editor for it, and does not take the answer for a save', () => {
    const { session, say, sent, load, modify, savedLocally } = open();
    load();
    modify();
    savedLocally();
    vi.advanceTimersByTime(CONFIRM_MS);
    sent.length = 0;
    session.downloadCopy('docx');
    expect(sent).toEqual([
      { id: 'Action_Export', values: { Format: 'docx', Notify: true }, target: EDITOR },
    ]);
    expect(session.getState().copy).toBe('preparing');
    say('Action_Save_Resp', { success: true, result: 'exportas', errorMsg: '' });
    expect(session.getState()).toMatchObject({ copy: 'idle', unsaved: true, alert: 'unsaved' });
  });

  it('does not take a refused save for a failed copy', () => {
    const { session, say, load } = open();
    load();
    session.downloadCopy('docx');
    say('Action_Save_Resp', { success: false, cmd: 'storage', result: 'saveprecondition' });
    expect(session.getState()).toMatchObject({ copy: 'preparing', alert: 'unsaved' });
  });

  it('says when the copy does not come', () => {
    const { session, say, load } = open();
    load();
    session.downloadCopy('docx');
    vi.advanceTimersByTime(COPY_MS);
    expect(session.getState().copy).toBe('failed');
    session.downloadCopy('docx');
    say('Action_Save_Resp', { success: false, result: 'failed' });
    expect(session.getState()).toMatchObject({ copy: 'failed', alert: null });
  });
});
