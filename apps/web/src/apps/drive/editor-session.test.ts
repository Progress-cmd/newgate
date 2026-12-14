// Suivi de l'enregistrement (D-86). Les séquences rejouées ici sont celles mesurées sur le vrai
// Collabora : après un refus, il annonce quand même « success: true » puis « Modified: false ».
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import {
  CONFIRM_MS,
  COPY_MS,
  createEditorSession,
  PROBE_MS,
  SILENCE_MS,
  SETTLED_MS,
} from './editor-session.ts';

const EDITOR = 'https://office.newgate.localhost';
const at = (second: number) => `2026-12-13T10:00:${String(second).padStart(2, '0')}.000Z`;

function open(renew = () => Promise.resolve({ accessToken: 'jeton-2', accessTokenTtl: 42 })) {
  const sent: { id: string; values: Record<string, unknown>; target: string }[] = [];
  const frame = {
    postMessage: (data: string, target: string) => {
      const message = JSON.parse(data) as { MessageId: string; Values: Record<string, unknown> };
      sent.push({ id: message.MessageId, values: message.Values, target });
    },
  } as unknown as Window;
  const renewToken = vi.fn(renew);
  const session = createEditorSession({ editorOrigin: EDITOR, frame: () => frame, renewToken });
  session.start();
  const raw = (data: unknown, from: { origin?: string; source?: unknown } = {}) => {
    const event = new MessageEvent('message', { data, origin: from.origin ?? EDITOR });
    Object.defineProperty(event, 'source', { value: 'source' in from ? from.source : frame });
    window.dispatchEvent(event);
  };
  const say = (id: string, values: object = {}, from = {}) => {
    raw(JSON.stringify({ MessageId: id, SendTime: 1, Values: values }), from);
  };
  return {
    session,
    sent,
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
});
afterEach(() => {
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
    vi.advanceTimersByTime(SILENCE_MS * 4);
    expect(session.getState().phase).toBe('loading');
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
    const { session, sent, load, modify } = open();
    load();
    modify();
    sent.length = 0;
    vi.advanceTimersByTime(PROBE_MS);
    expect(sent.map((m) => [m.id, m.values])).toEqual([
      ['Action_Save', { Notify: true, DontTerminateEdit: true, DontSaveIfUnmodified: true }],
    ]);
    expect(session.getState().alert).toBeNull();
    vi.advanceTimersByTime(CONFIRM_MS);
    expect(session.getState().alert).toBe('unsaved');
  });

  it('is not fooled by the document reloaded after a failure', () => {
    const { session, ids, load, modify } = open();
    load();
    modify();
    load();
    expect(ids().filter((id) => id === 'Host_PostmessageReady')).toHaveLength(2);
    // Le texte n'est plus dans l'éditeur : il reste à le dire, plus rien à enregistrer.
    expect(session.getState()).toMatchObject({ unsaved: false, alert: 'interrupted' });
    session.dismiss();
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('keeps the interruption visible even after a later save', () => {
    const { session, load, modify, savedLocally, stored } = open();
    load();
    modify();
    load();
    modify();
    savedLocally();
    stored(8);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: 'interrupted' });
  });

  it('reports a session closed before the save, and only then', () => {
    const { session, say, load, modify } = open();
    load();
    say('Session_Closed', { Reason: 'DocumentIdle' });
    expect(session.getState().alert).toBeNull();
    modify();
    say('Session_Closed', { Reason: 'ShuttingDown' });
    say('Doc_ModifiedStatus', { Modified: false });
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'interrupted' });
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

  it('asks only once when leaving twice', () => {
    const { session, ids, load, modify } = open();
    load();
    modify();
    expect(session.flush()).toBe(session.flush());
    expect(ids().filter((id) => id === 'Action_Save')).toHaveLength(1);
  });
});

describe('expired token', () => {
  it('sends a new one, and the pending save goes through', async () => {
    const { session, say, sent, load, modify, savedLocally, stored } = open();
    load();
    modify();
    savedLocally();
    sent.length = 0;
    say('App_TokenExpired');
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([
      { id: 'Reset_Access_Token', values: { token: 'jeton-2', ttl: '42' }, target: EDITOR },
    ]);
    await vi.advanceTimersByTimeAsync(CONFIRM_MS - 1);
    stored(8);
    expect(session.getState()).toMatchObject({ unsaved: false, alert: null });
  });

  it('says that the access is gone when the server refuses a new one', async () => {
    const { session, say, load, modify, savedLocally } = open(() =>
      Promise.reject(new ApiError(404, '/problems/not-found')),
    );
    load();
    modify();
    savedLocally();
    say('App_TokenExpired');
    await vi.advanceTimersByTimeAsync(0);
    expect(session.getState()).toMatchObject({ unsaved: true, alert: 'expired' });
    await vi.advanceTimersByTimeAsync(CONFIRM_MS * 2);
    expect(session.getState().alert).toBe('expired');
  });

  it('does not call a network failure an expired access', async () => {
    const { session, say, load, modify } = open(() =>
      Promise.reject(new ApiError(0, '/problems/network')),
    );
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
