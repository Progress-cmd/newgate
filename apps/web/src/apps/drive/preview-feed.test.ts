import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreviewFeed, PREVIEW_LOST_MS } from './preview-feed.ts';

describe('preview feed (D-129)', () => {
  let text = 'un';
  const send = vi.fn<(text: string) => void>();
  beforeEach(() => {
    vi.useFakeTimers();
    text = 'un';
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });
  function open(active = true) {
    const feed = createPreviewFeed(() => text);
    feed.attach(send);
    feed.setActive(active);
    const write = (next: string) => {
      text = next;
      feed.edited();
    };
    return { feed, write };
  }

  it('sends nothing before the frame listens, then the text at once', () => {
    const { feed, write } = open();
    write('deux');
    vi.advanceTimersByTime(5000);
    expect(send).not.toHaveBeenCalled();
    expect(feed.getState()).toBe('waiting');
    feed.heard('live');
    expect(send).toHaveBeenCalledExactlyOnceWith('deux');
    feed.heard('shown');
    expect(feed.getState()).toBe('shown');
  });

  it('gathers what is typed, and sends the last state only', () => {
    const { feed, write } = open();
    feed.heard('live');
    feed.heard('shown');
    send.mockClear();
    write('a');
    write('ab');
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(send).toHaveBeenCalledExactlyOnceWith('ab');
    vi.advanceTimersByTime(5000);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps sending while the typing goes on', () => {
    const { feed, write } = open();
    feed.heard('live');
    feed.heard('shown');
    send.mockClear();
    for (let i = 0; i < 20; i += 1) {
      write(`t${String(i)}`);
      vi.advanceTimersByTime(50);
      feed.heard('shown');
    }
    expect(send.mock.calls.length).toBeGreaterThan(2);
  });

  it('never sends while the frame is at work, and leaves a slow one the time to breathe', () => {
    const { feed, write } = open();
    feed.heard('live');
    write('deux');
    vi.advanceTimersByTime(800);
    expect(send).toHaveBeenCalledTimes(1);
    feed.heard('shown');
    vi.advanceTimersByTime(2000);
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenLastCalledWith('deux');
  });

  it('waits for a pause in the typing before formatting a heavy text again', () => {
    const { feed, write } = open();
    feed.heard('live');
    vi.advanceTimersByTime(300);
    feed.heard('shown');
    send.mockClear();
    for (let i = 0; i < 30; i += 1) {
      write(`t${String(i)}`);
      vi.advanceTimersByTime(200);
    }
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledExactlyOnceWith('t29');
  });

  it('sends nothing to a hidden preview, and catches up when it shows', () => {
    const { feed, write } = open(false);
    feed.heard('live');
    write('deux');
    vi.advanceTimersByTime(PREVIEW_LOST_MS * 2);
    expect(send).not.toHaveBeenCalled();
    expect(feed.getState()).toBe('waiting');
    feed.setActive(true);
    expect(send).toHaveBeenCalledExactlyOnceWith('deux');
    feed.heard('shown');
    feed.setActive(false);
    feed.setActive(true);
    // Rien de neuf : rien à refaire.
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('says when the frame does not answer, and when it does after all', () => {
    const { feed } = open();
    const told = vi.fn();
    feed.subscribe(told);
    vi.advanceTimersByTime(PREVIEW_LOST_MS);
    expect(feed.getState()).toBe('lost');
    expect(told).toHaveBeenCalledTimes(1);
    feed.heard('live');
    expect(feed.getState()).toBe('waiting');
    vi.advanceTimersByTime(PREVIEW_LOST_MS);
    expect(feed.getState()).toBe('lost');
    feed.heard('shown');
    expect(feed.getState()).toBe('shown');
    feed.heard('error');
    expect(feed.getState()).toBe('lost');
  });

  it('starts again with a new frame, and stops with the page', () => {
    const { feed, write } = open();
    feed.heard('live');
    feed.heard('shown');
    feed.restart();
    expect(feed.getState()).toBe('waiting');
    send.mockClear();
    write('deux');
    vi.advanceTimersByTime(1000);
    expect(send).not.toHaveBeenCalled();
    feed.heard('live');
    expect(send).toHaveBeenCalledExactlyOnceWith('deux');
    feed.heard('shown');
    write('trois');
    feed.detach();
    vi.advanceTimersByTime(PREVIEW_LOST_MS * 2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(feed.getState()).toBe('shown');
  });
});
