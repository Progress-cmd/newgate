import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETRY_MS } from './live.ts';
import { openPage } from './page.ts';
import { APP_ORIGIN, byId, mountPage, press, TICKET } from './test-support.ts';
import { MAX_FORMATTED_BYTES, startTextViewer } from './text.ts';

const LIVE = '#live=1&lang=fr';

/** Un canal sans délai : ce qu'un bout poste, l'autre le reçoit aussitôt. */
class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  other: FakePort | undefined;
  postMessage(data: unknown) {
    if (this.other?.closed === false) this.other.onmessage?.({ data });
  }
  close() {
    this.closed = true;
  }
}
class FakeChannel {
  port1 = new FakePort();
  port2 = new FakePort();
  constructor() {
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}

describe('live preview of a text being written (D-129)', () => {
  let stop: () => void = () => undefined;
  const request = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubGlobal('fetch', request);
    vi.stubGlobal('MessageChannel', FakeChannel);
  });
  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  function start(opts: Parameters<typeof mountPage>[1] = {}) {
    const mounted = mountPage('text', { hash: LIVE, ...opts });
    stop = startTextViewer(window);
    return mounted;
  }
  async function open() {
    const mounted = start();
    await vi.waitFor(() => {
      expect(mounted.sent()).toEqual([{ source: 'newgate-viewer', type: 'live' }]);
    });
    const given = mounted.postMessage.mock.calls[0]?.[2] as FakePort[];
    expect(given).toHaveLength(1);
    port = given[0] ?? new FakePort();
    return mounted;
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
  /** Un texte admis d'abord : la page est prête, et le piège serait mis en forme s'il passait. */
  async function refuses(send: () => void) {
    const { sent } = await open();
    say(text('vrai'));
    await shown(sent, 1);
    send();
    await pause();
    expect(formatted().textContent).toBe('vrai');
    await shown(sent, 1);
  }
  /** Le bout du canal que la page a remis à l'appli. */
  let port: FakePort;
  const say = (data: unknown) => {
    port.postMessage(data);
  };
  const text = (source: string) => source;
  const shown = (sent: () => Record<string, string>[], times: number) =>
    vi.waitFor(() => {
      expect(sent().filter(({ type }) => type === 'shown')).toHaveLength(times);
    });
  const formatted = () => byId('formatted');

  it('says it listens, to the app alone, then formats each text it is given', async () => {
    const { sent, postMessage } = await open();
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
    const { sent } = await open();
    say(text('# Titre\n\nun'));
    await shown(sent, 1);
    const title = formatted().querySelector('h1');
    say(text('# Titre\n\nun deux'));
    await shown(sent, 2);
    expect(formatted().querySelector('h1')).toBe(title);
    expect(formatted().querySelector('p')?.textContent).toBe('un deux');
  });

  it('keeps the rules of a file: no HTML, no image, no other link', async () => {
    const { sent } = await open();
    say(text('<b>x</b> ![a](https://example.org/a.png) [b](javascript:alert(1))'));
    await shown(sent, 1);
    expect(formatted().querySelector('b, img, a, script')).toBeNull();
    expect(formatted().textContent).toContain('<b>x</b>');
  });

  it('ignores what comes by any other way than its channel', async () => {
    await refuses(() => {
      for (const data of ['piège', { source: 'newgate-app', type: 'text', text: 'piège' }]) {
        const event = new MessageEvent('message', { data, origin: APP_ORIGIN });
        Object.defineProperty(event, 'source', { value: window.parent });
        window.dispatchEvent(event);
      }
    });
  });

  it.each([null, undefined, 3, { text: 'a' }, ['a']])(
    'ignores what is no text: %j',
    async (data) => {
      await refuses(() => {
        say(data);
      });
    },
  );

  it('hears nothing more once closed', async () => {
    await refuses(() => {
      stop();
      say('piège');
    });
    expect(port.other?.closed).toBe(true);
  });

  it.each([
    { hash: '#lang=fr' },
    { hash: `#t=${TICKET}&lang=fr&live=1` },
    // Sans l'adresse de l'appli, à personne non plus.
    { appOrigin: '__NEWGATE_APP_ORIGIN__' },
  ])('gives a channel to nobody else than the app, for a text it writes: %j', async (opts) => {
    request.mockImplementation(() => new Promise(() => undefined));
    const { postMessage } = start(opts);
    await pause();
    await pause();
    expect(postMessage.mock.calls.filter(([, , ports]) => ports !== undefined)).toEqual([]);
  });

  it('is only for the page of texts: an image or a PDF without a ticket fails', () => {
    for (const page of ['image', 'pdf'] as const) {
      const { sent } = mountPage(page, { hash: LIVE });
      const opened = openPage(window, { title: 'titleText' });
      expect(opened?.live).toBe(false);
      expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'error', code: 'load' }]);
      opened?.close();
    }
  });

  it('says why nothing shows, then formats again as soon as it can', async () => {
    const { sent } = await open();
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
    const { sent } = await open();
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
    clock.mockRestore();
  });

  it('tries once more by itself, after a pause: the computer may have been busy', async () => {
    const { sent } = await open();
    say(text('court'));
    await shown(sent, 1);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 600));
    try {
      const long = `# Long\n\n${'mot '.repeat(100)}`;
      say(text(long));
      expect(formatted().hidden).toBe(true);
      clock.mockImplementation(() => now);
      vi.advanceTimersByTime(RETRY_MS - 1);
      // Encore une frappe : l'attente repart.
      say(text(`${long}a`));
      vi.advanceTimersByTime(RETRY_MS - 1);
      expect(formatted().hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(formatted().hidden).toBe(false);
      expect(formatted().querySelector('h1')?.textContent).toBe('Long');
    } finally {
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it('asks the app for nothing with the keys, nor the browser to save the page', async () => {
    const { sent } = await open();
    press('ArrowRight');
    press('Escape');
    expect(press('s', { ctrlKey: true })).toBe(false);
    expect(sent()).toEqual([{ source: 'newgate-viewer', type: 'live' }]);
  });
});
