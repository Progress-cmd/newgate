import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_ORIGIN, byId, mountPage, press } from './test-support.ts';
import { MAX_FORMATTED_BYTES, startTextViewer } from './text.ts';

const LIVE = '#live=1&lang=fr';

describe('live preview of a text being written (D-129)', () => {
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

  function open(opts: Parameters<typeof mountPage>[1] = {}) {
    const mounted = mountPage('text', { hash: LIVE, ...opts });
    stop = startTextViewer(window);
    return mounted;
  }
  function say(data: unknown, from: { origin?: string; source?: unknown } = {}) {
    const event = new MessageEvent('message', { data, origin: from.origin ?? APP_ORIGIN });
    const source = 'source' in from ? from.source : window.parent;
    Object.defineProperty(event, 'source', { value: source });
    window.dispatchEvent(event);
  }
  const text = (source: string) => ({ source: 'newgate-app', type: 'text', text: source });
  const shown = (sent: () => Record<string, string>[], times: number) =>
    vi.waitFor(() => {
      expect(sent().filter(({ type }) => type === 'shown')).toHaveLength(times);
    });
  const formatted = () => byId('formatted');

  it('says it listens, to the app alone, then formats each text it is given', async () => {
    const { sent, postMessage } = open();
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'live' }]);
    say(text('# Un'));
    await shown(sent, 1);
    expect(formatted().querySelector('h1')?.textContent).toBe('Un');
    expect(formatted().hidden).toBe(false);
    expect(byId('controls').hidden).toBe(true);
    say(text('# Deux\n\n- [x] fait'));
    await shown(sent, 2);
    expect(formatted().querySelector('h1')?.textContent).toBe('Deux');
    expect(postMessage.mock.calls.every(([, target]) => target === APP_ORIGIN)).toBe(true);
    // Rien n'est lu au serveur : le texte vient de l'appli.
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps what did not change in place, so that the reading does not jump', async () => {
    const { sent } = open();
    say(text('# Titre\n\nun'));
    await shown(sent, 1);
    const title = formatted().querySelector('h1');
    say(text('# Titre\n\nun deux'));
    await shown(sent, 2);
    expect(formatted().querySelector('h1')).toBe(title);
    expect(formatted().querySelector('p')?.textContent).toBe('un deux');
  });

  it('keeps the rules of a file: no HTML, no image, no other link', async () => {
    const { sent } = open();
    say(text('<b>x</b> ![a](https://example.org/a.png) [b](javascript:alert(1))'));
    await shown(sent, 1);
    expect(formatted().querySelector('b, img, a, script')).toBeNull();
    expect(formatted().textContent).toContain('<b>x</b>');
  });

  it.each([
    ['another site', { origin: 'https://evil.example.test' }],
    ['another window of the app', { source: {} }],
    ['no window at all', { source: null }],
  ])('ignores a text sent by %s', async (_name, from) => {
    const { sent } = open();
    say(text('piège'), from);
    say(text('vrai'));
    await shown(sent, 1);
    expect(formatted().textContent).toBe('vrai');
  });

  it.each([
    ['nothing', null],
    ['a string', 'texte'],
    ['no text', { source: 'newgate-app', type: 'text' }],
    ['a text that is not one', { source: 'newgate-app', type: 'text', text: { a: 1 } }],
    ['another kind of message', { source: 'newgate-app', type: 'run', text: 'a' }],
    ['a message of another tool', { source: 'extension', type: 'text', text: 'a' }],
  ])('ignores %s', async (_name, data) => {
    const { sent } = open();
    say(data);
    say(text('vrai'));
    await shown(sent, 1);
    expect(formatted().textContent).toBe('vrai');
  });

  it('listens to nobody when it was opened to show a file', () => {
    mountPage('text', { hash: '#lang=fr' });
    stop = startTextViewer(window);
    say(text('piège'));
    expect(formatted().textContent).toBe('');
  });

  it('listens to nobody without the address of the app', async () => {
    const { sent } = open({ appOrigin: '__NEWGATE_APP_ORIGIN__' });
    say(text('piège'), { origin: '__NEWGATE_APP_ORIGIN__' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(formatted().textContent).toBe('');
    expect(sent()).toEqual([]);
  });

  it('says why nothing shows, then formats again as soon as it can', async () => {
    const { sent } = open();
    const note = byId('raw-only');
    say(text(' \n'));
    await shown(sent, 1);
    expect([note.hidden, note.textContent]).toEqual([
      false,
      'Le résultat mis en forme s’affichera ici.',
    ]);
    say(text('*'.repeat(300)));
    await shown(sent, 2);
    expect(note.textContent).toBe('Ce texte est trop lourd à mettre en forme.');
    expect(byId('status').textContent).toBe('Ce texte est trop lourd à mettre en forme.');
    expect(formatted().hidden).toBe(true);
    say(text('a'.repeat(MAX_FORMATTED_BYTES + 1)));
    await shown(sent, 3);
    expect(formatted().hidden).toBe(true);
    say(text('# Encore'));
    await shown(sent, 4);
    expect(note.hidden).toBe(true);
    expect(formatted().hidden).toBe(false);
    expect(formatted().querySelector('h1')?.textContent).toBe('Encore');
  });

  it('does not keep trying a text it gave up on for its time, until it is shorter', async () => {
    const { sent } = open();
    say(text('court'));
    await shown(sent, 1);
    const clock = vi.spyOn(performance, 'now');
    let now = 0;
    clock.mockImplementation(() => (now += 600));
    say(text(`# Long\n\n${'mot '.repeat(100)}`));
    await shown(sent, 2);
    expect(byId('raw-only').textContent).toBe('Ce texte est trop lourd à mettre en forme.');
    clock.mockImplementation(() => now);
    say(text(`# Long\n\n${'mot '.repeat(101)}`));
    await shown(sent, 3);
    expect(formatted().hidden).toBe(true);
    say(text(`# Long\n\n${'mot '.repeat(50)}`));
    await shown(sent, 4);
    expect(formatted().hidden).toBe(false);
    // Et au bout d'un moment : l'ordinateur était peut-être occupé.
    clock.mockImplementation(() => (now += 600));
    say(text(`# Long\n\n${'mot '.repeat(100)}`));
    await shown(sent, 5);
    expect(formatted().hidden).toBe(true);
    now += 60_000;
    clock.mockImplementation(() => now);
    say(text(`# Long\n\n${'mot '.repeat(100)}`));
    await shown(sent, 6);
    expect(formatted().hidden).toBe(false);
    clock.mockRestore();
  });

  it('asks the app for nothing with the keys, nor the browser to save the page', () => {
    const { sent } = open();
    press('ArrowRight');
    press('Escape');
    expect(press('s', { ctrlKey: true })).toBe(false);
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'live' }]);
  });
});
