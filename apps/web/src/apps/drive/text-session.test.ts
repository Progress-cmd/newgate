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
});
