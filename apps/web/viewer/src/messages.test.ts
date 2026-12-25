import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindKeys } from './keys.ts';
import { createMessenger } from './messages.ts';
import { APP_ORIGIN, mountPage, press } from './test-support.ts';

describe('createMessenger', () => {
  it('posts to the origin of the app only', () => {
    const { postMessage } = mountPage('image');
    const send = createMessenger(window);
    send('ready');
    send('error', 'password');
    send('page', 7);
    expect(postMessage.mock.calls).toEqual([
      [{ source: 'newgate-viewer', type: 'ready' }, APP_ORIGIN],
      [{ source: 'newgate-viewer', type: 'error', code: 'password' }, APP_ORIGIN],
      [{ source: 'newgate-viewer', type: 'page', page: 7 }, APP_ORIGIN],
    ]);
  });

  it.each(['__NEWGATE_APP_ORIGIN__', '*', '', 'http://app.example.test', 'https://a.test/x'])(
    'says nothing when the page was not given an origin (%j)',
    (appOrigin) => {
      const { postMessage } = mountPage('image', { appOrigin });
      createMessenger(window)('ready');
      expect(postMessage).not.toHaveBeenCalled();
    },
  );
});

describe('keys', () => {
  let abort = new AbortController();
  afterEach(() => {
    abort.abort();
    abort = new AbortController();
    document.documentElement.dir = '';
  });

  function bind(extra: Partial<Parameters<typeof bindKeys>[1]> = {}) {
    document.body.innerHTML =
      '<div role="group"><button type="button" id="b">b</button><input id="i"></div>' +
      '<div id="region" tabindex="0"></div>';
    const send = vi.fn();
    const region = document.getElementById('region') as HTMLElement;
    bindKeys(window, { send, region, signal: abort.signal, ...extra });
    return { send, region };
  }

  it('sends close for Escape, prev and next for the arrows', () => {
    const { send } = bind();
    for (const key of ['Escape', 'ArrowLeft', 'ArrowRight']) press(key);
    expect(send.mock.calls).toEqual([['close'], ['prev'], ['next']]);
  });

  it('mirrors the arrows from right to left', () => {
    const { send } = bind();
    document.documentElement.dir = 'rtl';
    press('ArrowLeft');
    expect(send).toHaveBeenCalledWith('next');
  });

  it('keeps the arrows with a modifier, on repeat, in a field or on a button of the bar', () => {
    const { send } = bind();
    for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }])
      press('ArrowRight', init);
    press('ArrowRight', { repeat: true });
    for (const id of ['b', 'i']) press('ArrowRight', {}, document.getElementById(id) ?? undefined);
    expect(send).not.toHaveBeenCalled();
  });

  it('keeps the arrows while the content scrolls sideways, even at its edge', () => {
    const { send, region } = bind();
    Object.defineProperty(region, 'clientWidth', { value: 100 });
    Object.defineProperty(region, 'scrollWidth', { value: 102 });
    press('ArrowRight');
    press('ArrowLeft');
    expect(send).not.toHaveBeenCalled();
  });

  it('lets the page consume Escape first', () => {
    const { send } = bind({ onEscape: () => true });
    press('Escape');
    expect(send).not.toHaveBeenCalled();
  });

  it('zooms only when the scroll region has the focus', () => {
    const zoom = vi.fn();
    const { region } = bind({ zoom });
    press('+');
    expect(zoom).not.toHaveBeenCalled();
    for (const key of ['+', '-', '0']) press(key, {}, region);
    press('+', { ctrlKey: true }, region);
    expect(zoom.mock.calls).toEqual([['in'], ['out'], ['fit']]);
  });
});
