import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import { createTextSession, type TextServer } from './text-session.ts';

const format = { bom: false, lineEnding: 'lf' } as const;
const refusal = (status: number, slug: string, extra = {}) =>
  new ApiError(status, `/problems/${slug}`, undefined, undefined, extra);

/** Un serveur qui tient un seul fichier, au contenu `c0`, `c1`… */
function setup(options: { begin?: ApiError } = {}) {
  let n = 0;
  let text = 'avant';
  const current = () => `c${String(n)}`;
  let begun = 0;
  const server = {
    begin: vi.fn<TextServer['begin']>(() => {
      begun += 1;
      return options.begin === undefined
        ? Promise.resolve({ session: `s${String(begun)}`, contentId: current() })
        : Promise.reject(options.begin);
    }),
    renew: vi.fn<TextServer['renew']>(() => Promise.resolve({ contentId: current() })),
    save: vi.fn<TextServer['save']>((_session, input) => {
      if (input.contentId !== current()) return Promise.reject(refusal(409, 'text-changed'));
      n += 1;
      text = input.text;
      return Promise.resolve({ contentId: current() });
    }),
    end: vi.fn<TextServer['end']>(() => Promise.resolve()),
  } satisfies TextServer;
  let typed = 'avant';
  const session = createTextSession({
    server,
    base: { contentId: 'c0', format },
    read: () => typed,
  });
  return {
    server,
    session,
    type(value: string) {
      typed = value;
      session.edited();
    },
    /** Quelqu'un d'autre écrit. */
    foreign() {
      n += 1;
      text = 'autre';
    },
    stored: () => text,
    state: () => session.getState(),
  };
}

const seconds = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('saving', () => {
  it('waits five seconds after the last key, and saves once', async () => {
    const f = setup();
    await f.session.start();
    expect(f.state().phase).toBe('saved');
    f.type('a');
    expect(f.state().phase).toBe('unsaved');
    await seconds(4);
    f.type('ab');
    await seconds(4);
    expect(f.server.save).not.toHaveBeenCalled();
    await seconds(1);
    expect(f.stored()).toBe('ab');
    expect(f.state().phase).toBe('saved');
    await seconds(60);
    expect(f.server.save).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a pause that never comes', async () => {
    const f = setup();
    await f.session.start();
    for (let i = 0; i < 31; i += 1) {
      f.type(`texte ${String(i)}`);
      await seconds(1);
    }
    expect(f.server.save).toHaveBeenCalledTimes(1);
  });

  it('saves what was typed while a save was on its way, one at a time', async () => {
    const f = setup();
    await f.session.start();
    let answer: () => void = () => undefined;
    f.server.save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => {
            f.server.save.mockClear();
            resolve({ contentId: 'c0' });
          };
        }),
    );
    f.type('un');
    void f.session.saveNow();
    await seconds(0);
    expect(f.state().phase).toBe('saving');
    f.type('deux');
    void f.session.saveNow();
    await seconds(10);
    expect(f.server.save).toHaveBeenCalledTimes(1);
    answer();
    await seconds(0);
    expect(f.stored()).toBe('deux');
    expect(f.state().phase).toBe('saved');
  });

  it('sends nothing when nothing changed', async () => {
    const f = setup();
    await f.session.start();
    expect(await f.session.saveNow()).toBe(true);
    expect(f.server.save).not.toHaveBeenCalled();
  });

  it('tries again by itself when the server does not answer, and says it is not saved', async () => {
    const f = setup();
    await f.session.start();
    f.server.save
      .mockRejectedValueOnce(refusal(0, 'network'))
      .mockRejectedValueOnce(refusal(503, 'unavailable'));
    f.type('a');
    await seconds(5);
    expect(f.state().phase).toBe('failed');
    expect(f.state().problem).toBeNull();
    await seconds(20);
    expect(f.stored()).toBe('a');
    expect(f.state().phase).toBe('saved');
  });

  it('does not insist on a refusal, but tries again with the next text', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValueOnce(refusal(413, 'file-too-large'));
    f.type('trop');
    await seconds(5);
    expect(f.state()).toMatchObject({
      phase: 'failed',
      problem: { kind: 'refused', error: { status: 413 } },
    });
    await seconds(300);
    expect(f.server.save).toHaveBeenCalledTimes(1);
    f.type('moins');
    await seconds(5);
    expect(f.state()).toMatchObject({ phase: 'saved', problem: null });
  });

  it('goes on when only the answer of its own save was lost', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockImplementationOnce(() => {
      f.foreign();
      return Promise.reject(refusal(0, 'network'));
    });
    f.type('a');
    await seconds(5);
    f.server.save.mockRejectedValueOnce(refusal(409, 'text-changed', { written: 'c1' }));
    await seconds(30);
    expect(f.stored()).toBe('a');
    expect(f.state()).toMatchObject({ phase: 'saved', problem: null });
  });
});

describe('never over someone else', () => {
  it('stops at a changed content, and keeps saying that the text is not saved', async () => {
    const f = setup();
    await f.session.start();
    f.foreign();
    f.type('a');
    await seconds(5);
    expect(f.state()).toMatchObject({ phase: 'failed', problem: { kind: 'changed' } });
    f.type('ab');
    await seconds(600);
    expect(f.server.save).toHaveBeenCalledTimes(1);
    expect(f.stored()).toBe('autre');
    expect(f.session.mayLose()).toBe(true);
  });

  it('names who is writing, at the opening and later', async () => {
    const taken = refusal(409, 'text-in-use', { holder: 'Carol' });
    const refused = setup({ begin: taken });
    await refused.session.start();
    expect(refused.state().problem).toEqual({ kind: 'taken', holder: 'Carol' });

    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValueOnce(taken);
    f.type('a');
    await seconds(5);
    expect(f.state().problem).toEqual({ kind: 'taken', holder: 'Carol' });
  });

  it('takes over from another device only when asked, and goes on from the same text', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValueOnce(refusal(409, 'text-open-elsewhere'));
    f.type('a');
    await seconds(5);
    expect(f.state().problem).toEqual({ kind: 'elsewhere' });
    expect(f.server.begin).toHaveBeenCalledTimes(1);
    await f.session.takeOver();
    expect(f.server.begin).toHaveBeenLastCalledWith(true);
    await seconds(0);
    expect(f.stored()).toBe('a');

    f.server.save.mockRejectedValueOnce(refusal(409, 'text-open-elsewhere'));
    f.type('b');
    await seconds(5);
    f.foreign();
    await f.session.takeOver();
    expect(f.state().problem).toEqual({ kind: 'changed' });
    expect(f.stored()).toBe('autre');
  });

  it('begins again once when the session is over, and says when the file is gone', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValueOnce(refusal(404, 'not-found'));
    f.type('a');
    await seconds(5);
    expect(f.stored()).toBe('a');
    expect(f.state()).toMatchObject({ phase: 'saved', problem: null });

    f.server.save.mockRejectedValueOnce(refusal(404, 'not-found'));
    f.server.begin.mockRejectedValueOnce(refusal(404, 'not-found'));
    f.type('b');
    await seconds(5);
    expect(f.state()).toMatchObject({ phase: 'failed', problem: { kind: 'gone' } });
  });
});

describe('holding the file', () => {
  it('holds it while someone types, and lets it go after ten minutes without a key', async () => {
    const f = setup();
    await f.session.start();
    f.type('a');
    await seconds(600);
    const held = f.server.renew.mock.calls.length;
    expect(held).toBeGreaterThanOrEqual(19);
    await seconds(600);
    expect(f.server.renew.mock.calls.length).toBeLessThanOrEqual(held + 1);
    // La frappe suivante le reprend aussitôt.
    f.server.renew.mockClear();
    f.type('b');
    await seconds(0);
    expect(f.server.renew).toHaveBeenCalledTimes(1);
  });

  it('says at the first key back that someone wrote in the meantime', async () => {
    const f = setup();
    await f.session.start();
    await seconds(900);
    f.foreign();
    f.type('b');
    await seconds(0);
    expect(f.state().problem).toEqual({ kind: 'changed' });
    await seconds(60);
    expect(f.stored()).toBe('autre');
  });

  it('does not lose the hand over one renewal that fails', async () => {
    const f = setup();
    await f.session.start();
    f.server.renew.mockRejectedValueOnce(refusal(0, 'network'));
    f.type('a');
    await seconds(65);
    expect(f.state()).toMatchObject({ phase: 'saved', problem: null });
    expect(f.server.renew.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('takes its own session back at the opening when told to', async () => {
    const f = setup();
    await f.session.start(true);
    expect(f.server.begin).toHaveBeenCalledWith(true);
  });

  it('saves, then frees the file, when leaving', async () => {
    const f = setup();
    await f.session.start();
    f.type('a');
    expect(await f.session.saveNow()).toBe(true);
    f.session.abandon();
    expect(f.stored()).toBe('a');
    expect(f.server.end).toHaveBeenCalledWith('s1');
    await seconds(600);
    expect(f.server.renew).not.toHaveBeenCalled();
  });

  it('says that the text may be lost, and sends nothing once left', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValue(refusal(0, 'network'));
    f.type('a');
    expect(await f.session.saveNow()).toBe(false);
    expect(f.session.mayLose()).toBe(true);
    expect(f.server.end).not.toHaveBeenCalled();
    f.session.abandon();
    expect(f.server.end).toHaveBeenCalledTimes(1);
    const calls = f.server.save.mock.calls.length;
    await seconds(600);
    expect(f.server.save).toHaveBeenCalledTimes(calls);
  });

  it.each([
    ['network', 0],
    ['unavailable', 503],
    ['rate-limited', 429],
  ])('saves what was typed although the opening failed once: %s', async (slug, status) => {
    const f = setup();
    f.server.begin.mockRejectedValueOnce(refusal(status, slug));
    await f.session.start();
    f.type('a');
    await seconds(40);
    expect(f.stored()).toBe('a');
    expect(f.state()).toEqual({ phase: 'saved', problem: null, stalled: false });
  });

  it('saves what was typed during an opening that lasts', async () => {
    const f = setup();
    let answer: (value: { session: string; contentId: string }) => void = () => undefined;
    f.server.begin.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    void f.session.start();
    f.type('a');
    await seconds(20);
    expect(f.server.begin).toHaveBeenCalledTimes(1);
    answer({ session: 's1', contentId: 'c0' });
    await seconds(5);
    expect(f.stored()).toBe('a');
  });

  it('says that a file will not open for writing, instead of waiting for a shorter text', async () => {
    const f = setup({ begin: refusal(413, 'file-too-large') });
    await f.session.start();
    expect(f.state().problem?.kind).toBe('closed');
    f.type('a');
    await seconds(60);
    expect(f.server.begin).toHaveBeenCalledTimes(1);
    expect(f.session.mayLose()).toBe(true);
  });

  it('does not send the text at each key while saving fails, nor before the time asked', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValue(new ApiError(429, '/problems/rate-limited', 60));
    f.type('a');
    await seconds(5);
    expect(f.state()).toEqual({ phase: 'failed', problem: null, stalled: true });
    for (let n = 0; n < 250; n++) {
      f.type(`a${String(n)}`);
      expect(f.state().phase).toBe('failed');
      await seconds(0.2);
    }
    expect(f.server.save).toHaveBeenCalledTimes(1);
    await seconds(11);
    expect(f.server.save).toHaveBeenCalledTimes(2);
  });

  it('does not send a refused text at each key either', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValue(refusal(413, 'file-too-large'));
    f.type('a');
    await seconds(40);
    for (let n = 0; n < 100; n++) {
      f.type(`a${String(n)}`);
      await seconds(0.2);
    }
    expect(f.server.save).toHaveBeenCalledTimes(1);
    expect(f.state().problem?.kind).toBe('refused');
    await seconds(5);
    expect(f.server.save).toHaveBeenCalledTimes(2);
  });

  it.each([
    [507, 'quota-exceeded'],
    [429, 'daily-upload-limit'],
    [409, 'too-many-items'],
  ])('tells a full space from a silent server: %i %s', async (status, slug) => {
    const f = setup();
    await f.session.start();
    f.server.save.mockRejectedValue(refusal(status, slug));
    f.type('a');
    await seconds(5);
    expect(f.state().problem?.kind).toBe('refused');
  });

  it('asks for one session only when a renewal and a save both find it over', async () => {
    const f = setup();
    await f.session.start();
    f.server.renew.mockRejectedValueOnce(refusal(404, 'not-found'));
    f.server.save.mockRejectedValueOnce(refusal(404, 'not-found'));
    let answer: (value: { session: string; contentId: string }) => void = () => undefined;
    f.server.begin.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await seconds(29);
    f.type('a');
    await seconds(1);
    const saved = f.session.saveNow();
    await seconds(0);
    expect(f.server.begin).toHaveBeenCalledTimes(2);
    answer({ session: 's2', contentId: 'c0' });
    expect(await saved).toBe(true);
    expect(f.stored()).toBe('a');
  });

  it('does not take its own save, whose answer was lost, for the work of someone else', async () => {
    const f = setup();
    await f.session.start();
    f.server.save.mockImplementationOnce(() => {
      f.foreign();
      return Promise.reject(refusal(0, 'network'));
    });
    f.server.save.mockRejectedValue(refusal(0, 'network'));
    f.type('a');
    await seconds(65);
    expect(f.server.renew).toHaveBeenCalled();
    expect(f.state().problem).toBeNull();
  });

  it('gives back a session obtained after the page is gone', async () => {
    const f = setup();
    const opening = f.session.start();
    f.session.abandon();
    await opening;
    expect(f.server.end).toHaveBeenCalledExactlyOnceWith('s1');
  });
});
