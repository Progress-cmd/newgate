// Visionneuse d'images et de PDF dans Fichiers (D-94, maquettes drive-visionneuse.md). jsdom ne charge pas les
// iframes : les tests déclenchent eux-mêmes leurs `load` et les messages de la page.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DriveNode, type PreviewLink } from '../../lib/api.ts';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';
import type { ScanInfo } from './scan-status.tsx';

const ROOT = '0193a000-0000-7000-8000-000000000001';
const NOW = '2026-12-21T09:00:00.000Z';
const t = fr.drive.viewer;
let seq = 1;

const scan = (over: Partial<ScanInfo> = {}): ScanInfo => ({
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
  ...over,
});

const file = (name: string, over: Partial<DriveNode> = {}): DriveNode => ({
  nodeId: `0193a000-0000-7000-8000-${String(++seq).padStart(12, '0')}`,
  kind: 'file',
  parentId: ROOT,
  name,
  sizeBytes: 3000,
  createdAt: NOW,
  updatedAt: NOW,
  trashedAt: null,
  scan: scan(),
  preview: name.endsWith('.pdf') ? 'pdf' : name.endsWith('.png') ? 'image' : null,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  ...over,
});

const root: DriveNode = {
  nodeId: ROOT,
  kind: 'root',
  parentId: null,
  name: '',
  sizeBytes: 0,
  createdAt: NOW,
  updatedAt: NOW,
  trashedAt: null,
  scan: null,
  preview: null,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
};

interface Options {
  previewEnabled?: boolean;
  officeEnabled?: boolean;
  /** Pages suivantes du dossier. */
  more?: DriveNode[][];
  api?: Partial<ApiClient>;
  config?: typeof CONFIG;
}

function open(initial: DriveNode[], options: Options = {}) {
  let items = initial;
  const more = options.more ?? [];
  let tickets = 0;
  const link = (nodeId: string): PreviewLink => ({
    kind: 'image',
    url: `${CONFIG.contentOrigin ?? ''}/v/image.html#t=${nodeId}.${String(++tickets)}`,
    expiresAt: NOW,
  });
  const base = {
    getDriveRoot: vi.fn(() => Promise.resolve(root)),
    getDriveNode: vi.fn(() => Promise.resolve({ ...root, path: [] })),
    listDriveChildren: vi.fn((_id: string, cursor?: string) => {
      const page = cursor === undefined ? 0 : Number(cursor);
      return Promise.resolve({
        items: page === 0 ? [...items] : [...(more[page - 1] ?? [])],
        next: page < more.length ? String(page + 1) : null,
      });
    }),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 1,
        reservedBytes: 0,
        limitBytes: 1e9,
        maxFileBytes: 1e9,
        officeEnabled: options.officeEnabled ?? false,
        previewEnabled: options.previewEnabled ?? true,
      }),
    ),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: NOW }),
    ),
    issueDrivePreview: vi.fn((nodeId: string) => Promise.resolve(link(nodeId))),
  } satisfies Partial<ApiClient>;
  const api = { ...base, ...options.api } as typeof base;
  const view = renderApp({
    path: '/drive',
    api,
    ...(options.config === undefined ? {} : { config: options.config }),
  });
  return {
    ...view,
    api,
    link,
    set: (next: DriveNode[]) => {
      items = next;
    },
  };
}

const dialog = () => screen.getByRole('dialog');
const queryDialog = () => screen.queryByRole('dialog');
const frame = () => document.querySelector<HTMLIFrameElement>('dialog iframe');
const theFrame = async () => {
  await waitFor(() => {
    expect(frame()).not.toBeNull();
  });
  return frame() as HTMLIFrameElement;
};
const button = (name: string) => within(dialog()).getByRole('button', { name });
const heading = () => within(dialog()).getByRole('heading', { level: 2 });
/** Région live intérieure au dialogue : celle de l'application est inerte derrière lui. */
const said = () => dialog().querySelector('[aria-live="polite"]')?.textContent ?? '';
const appSaid = () =>
  [...document.querySelectorAll('[aria-live="polite"]')]
    .filter((region) => region.closest('dialog') === null)
    .map((region) => region.textContent)
    .join('');
const rowButton = (name: string) => screen.findByRole('button', { name });
const unavailable = (name: string) => button(name).getAttribute('aria-disabled') === 'true';

async function show(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await rowButton(name));
  return dialog();
}

interface Message {
  type: string;
  code?: string;
  page?: unknown;
  source?: string;
}

function post(message: Message, from: { origin?: string; source?: Window | null } = {}) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { source: 'newgate-viewer', ...message },
        origin: from.origin ?? 'null',
        source: from.source === undefined ? (frame()?.contentWindow ?? null) : from.source,
      }),
    );
  });
}

const load = () => {
  act(() => {
    fireEvent.load(frame() as HTMLIFrameElement);
  });
};

const setOnline = (value: boolean) => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value });
  act(() => {
    window.dispatchEvent(new Event(value ? 'online' : 'offline'));
  });
};

const problem = (status: number, slug: string, reason?: string) =>
  new ApiError(status, `/problems/${slug}`, undefined, reason);

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

let downloads: string[] = [];
beforeEach(() => {
  downloads = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.getAttribute('href') ?? '');
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
});

describe('the list', () => {
  it('has no viewer at all without previewEnabled', async () => {
    const { api } = open([file('photo.png'), file('notes.txt')], { previewEnabled: false });
    const user = userEvent.setup();
    await screen.findByRole('rowheader', { name: /photo\.png/ });
    expect(screen.queryByRole('button', { name: 'photo.png' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'notes.txt' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions pour photo.png' }));
    expect(screen.queryByRole('menuitem', { name: t.open })).toBeNull();
    expect(api.issueDrivePreview).not.toHaveBeenCalled();
  });

  it('opens the viewer from the name of any file, but keeps the editor for an Office file', async () => {
    open([file('photo.png'), file('notes.txt'), file('rapport.docx')], { officeEnabled: true });
    const name = await rowButton('photo.png');
    expect(name.getAttribute('aria-haspopup')).toBe('dialog');
    expect(await rowButton('notes.txt')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'rapport.docx' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'rapport.docx' })).toBeNull();
  });

  it('offers « Aperçu » first in the menu of a previewable file only', async () => {
    const user = userEvent.setup();
    open([file('photo.png'), file('notes.txt')]);
    await user.click(await rowButton('Actions pour photo.png'));
    expect(screen.getAllByRole('menuitem')[0]?.textContent).toBe(t.open);
    await user.keyboard('{Escape}');
    await user.click(await rowButton('Actions pour notes.txt'));
    expect(screen.queryByRole('menuitem', { name: t.open })).toBeNull();
  });
});

describe('the frame', () => {
  it('is sandboxed without allow-same-origin, named after the file, without referrer', async () => {
    const user = userEvent.setup();
    const [photo] = [file('photo.png')];
    const { api } = open([photo]);
    await show(user, 'photo.png');
    expect(screen.getByRole('dialog', { name: 'photo.png' })).toBeTruthy();
    const iframe = await theFrame();
    expect(iframe.getAttribute('sandbox')).toBe(
      'allow-scripts allow-popups allow-popups-to-escape-sandbox',
    );
    expect(iframe.title).toBe('photo.png');
    expect(iframe.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(iframe.getAttribute('src')).toBe(
      `${CONFIG.contentOrigin ?? ''}/v/image.html#t=${photo.nodeId}.1&lang=fr`,
    );
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(1);
  });

  it('adds the language of the interface to the fragment', async () => {
    const user = userEvent.setup();
    const { i18n } = open([file('photo.png')]);
    await rowButton('photo.png');
    await act(() => i18n.changeLanguage('en'));
    await show(user, 'photo.png');
    expect((await theFrame()).getAttribute('src')).toMatch(/&lang=en$/);
    expect(button(en.drive.viewer.next)).toBeTruthy();
  });

  it('asks the page to format a Markdown file, and no other', async () => {
    const user = userEvent.setup();
    open([file('LISEZ-MOI.MD', { preview: 'text' }), file('notes.txt', { preview: 'text' })]);
    await show(user, 'LISEZ-MOI.MD');
    expect((await theFrame()).getAttribute('src')).toMatch(/&lang=fr&md=1$/);
    await user.click(button(t.next));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/&lang=fr$/);
    });
  });

  it('is never built from an address outside the content origin', async () => {
    const user = userEvent.setup();
    open([file('photo.png')], {
      api: {
        issueDrivePreview: vi.fn(() =>
          Promise.resolve({
            kind: 'image' as const,
            url: 'https://evil.test/v/image.html#t=x',
            expiresAt: NOW,
          }),
        ),
      },
    });
    await show(user, 'photo.png');
    expect(await within(dialog()).findByRole('button', { name: t.retry })).toBeTruthy();
    expect(dialog().textContent).toContain(t.failed);
    expect(frame()).toBeNull();
  });

  it('is a new element for each file', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    const first = await theFrame();
    await user.click(button(t.next));
    await waitFor(() => {
      expect(frame()?.title).toBe('b.png');
    });
    expect(frame()).not.toBe(first);
  });

  it('shows the opening state, then covers the frame until its first load', async () => {
    const user = userEvent.setup();
    open([file('photo.png')]);
    await show(user, 'photo.png');
    await theFrame();
    expect(within(dialog()).getByText(t.opening)).toBeTruthy();
    // Chargement : Télécharger et Fermer restent utilisables.
    expect(unavailable(fr.drive.download)).toBe(false);
    expect(unavailable(t.close)).toBe(false);
    load();
    expect(within(dialog()).queryByText(t.opening)).toBeNull();
  });

  it('closes on the second load: the page went elsewhere', async () => {
    const user = userEvent.setup();
    open([file('photo.png')]);
    await show(user, 'photo.png');
    await theFrame();
    load();
    expect(queryDialog()).not.toBeNull();
    load();
    await waitFor(() => {
      expect(queryDialog()).toBeNull();
    });
    expect(document.activeElement).toBe(await rowButton('photo.png'));
    await waitFor(() => {
      expect(appSaid()).toBe(t.closedNavigation);
    });
  });
});

// Firefox n'émet pas de second `load` pour une navigation que `frame-src` refuse : la violation la signale.
describe('a navigation of the frame refused by the CSP', () => {
  const violate = (effectiveDirective: string) => {
    act(() => {
      const event = new Event('securitypolicyviolation', { bubbles: true });
      Object.defineProperty(event, 'effectiveDirective', { value: effectiveDirective });
      document.dispatchEvent(event);
    });
  };

  it('closes the viewer, and ignores the violations of other directives', async () => {
    const user = userEvent.setup();
    open([file('photo.png')]);
    await show(user, 'photo.png');
    await theFrame();
    load();
    violate('img-src');
    expect(queryDialog()).not.toBeNull();
    violate('frame-src');
    await waitFor(() => {
      expect(queryDialog()).toBeNull();
    });
    expect(document.activeElement).toBe(await rowButton('photo.png'));
    await waitFor(() => {
      expect(appSaid()).toBe(t.closedNavigation);
    });
  });
});

describe('messages of the page', () => {
  async function shown() {
    const user = userEvent.setup();
    const view = open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    await theFrame();
    return { user, ...view };
  }

  it.each([
    ['another window, even with the null origin', () => ({ source: window })],
    ['no window', () => ({ source: null })],
    ['the frame with a real origin', () => ({ origin: CONFIG.contentOrigin ?? '' })],
  ])('ignores a message from %s', async (_name, from) => {
    await shown();
    post({ type: 'close' }, from());
    post({ type: 'next' }, from());
    expect(heading().textContent).toBe('a.png');
  });

  it('ignores a message that is not the viewer’s', async () => {
    await shown();
    post({ type: 'close', source: 'autre' });
    expect(queryDialog()).not.toBeNull();
  });

  it('closes on close', async () => {
    await shown();
    post({ type: 'close' });
    expect(queryDialog()).toBeNull();
  });

  it('keeps the frame while the page waits for a password', async () => {
    await shown();
    const iframe = frame();
    load();
    post({ type: 'error', code: 'password' });
    expect(frame()).toBe(iframe);
    expect(within(dialog()).queryByRole('alert')).toBeNull();
  });

  it('removes a frame that never showed on a load failure, and « Réessayer » asks for a new ticket', async () => {
    const { user, api } = await shown();
    post({ type: 'error', code: 'load' });
    expect(frame()).toBeNull();
    // Une seule annonce : la région intérieure, pas en plus un rôle `alert`.
    expect(dialog().textContent).toContain(t.failed);
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    await waitFor(() => {
      expect(said()).toBe(t.failed);
    });
    await user.click(button(t.retry));
    expect((await theFrame()).getAttribute('src')).toContain('.2&');
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(2);
  });

  it('renews a ticket expired before display once, silently, then says so', async () => {
    const { user, api } = await shown();
    const before = said();
    post({ type: 'error', code: 'expired' });
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toContain('.2&');
    });
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    expect(said()).toBe(before);
    post({ type: 'error', code: 'expired' });
    expect(frame()).toBeNull();
    expect(dialog().textContent).toContain(t.expired);
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(2);
    await user.click(button(t.retry));
    await theFrame();
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(3);
  });

  it('gives the renewal back for the next file', async () => {
    const { user, api } = await shown();
    post({ type: 'error', code: 'expired' });
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toContain('.2&');
    });
    await user.click(button(t.next));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toContain('.3&');
    });
    post({ type: 'error', code: 'expired' });
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toContain('.4&');
    });
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(4);
  });

  it('offers « Réessayer » when the page stays silent for 20 s, until it speaks', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    open([file('a.png')]);
    await show(user, 'a.png');
    const iframe = await theFrame();
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(within(dialog()).queryByText(t.slow)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(within(dialog()).getAllByText(t.slow).length).toBeGreaterThan(0);
    // Le bandeau n'annonce pas lui-même : la région intérieure le fait.
    expect(within(dialog()).getAllByText(t.slow)[0]?.closest('[role="status"]')).toBeNull();
    expect(button(t.retry)).toBeTruthy();
    expect(frame()).toBe(iframe);
    post({ type: 'ready' });
    expect(within(dialog()).queryByRole('button', { name: t.retry })).toBeNull();
    expect(frame()).toBe(iframe);
  });

  it('never calls slow a page that answered in time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    open([file('a.pdf')]);
    await show(user, 'a.pdf');
    await theFrame();
    post({ type: 'error', code: 'password' });
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(within(dialog()).queryByText(t.slow)).toBeNull();
  });
});

describe('a preview already shown', () => {
  async function displayed() {
    const user = userEvent.setup();
    const image = file('a.png');
    const view = open([image, file('b.png')]);
    await show(user, 'a.png');
    const iframe = await theFrame();
    load();
    post({ type: 'ready' });
    return { user, image, iframe, ...view };
  }

  it.each(['load', 'expired'])(
    'stays on a later « %s » failure, under a banner that offers « Réessayer »',
    async (code) => {
      const { user, api, iframe } = await displayed();
      post({ type: 'error', code });
      // Plusieurs plages en échec : le même bandeau, la même annonce.
      post({ type: 'error', code });
      expect(frame()).toBe(iframe);
      expect(within(dialog()).queryByRole('alert')).toBeNull();
      await waitFor(() => {
        expect(said()).toBe(t.partial);
      });
      expect(within(dialog()).getAllByRole('button', { name: t.retry })).toHaveLength(1);
      expect(api.issueDrivePreview).toHaveBeenCalledTimes(1);
      await user.click(button(t.retry));
      await waitFor(() => {
        expect(frame()?.getAttribute('src')).toContain('.2&');
      });
      expect(within(dialog()).queryByRole('button', { name: t.retry })).toBeNull();
    },
  );

  it('reopens at the page that was being read, for this file only', async () => {
    const { user } = await displayed();
    for (const page of [7, 'x', 0, 2.5, 1e9]) post({ type: 'page', page });
    post({ type: 'error', code: 'load' });
    await user.click(button(t.retry));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/\.2&lang=fr&page=7$/);
    });
    await user.click(button(t.next));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/\.3&lang=fr$/);
    });
  });

  it('ignores the page a file announces while the next one is taking its place', async () => {
    await displayed();
    act(() => {
      post({ type: 'next' });
      post({ type: 'page', page: 9 });
    });
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/\.2&lang=fr$/);
    });
  });

  it('starts again at the first page when the page being read is the one that fails', async () => {
    const { user } = await displayed();
    post({ type: 'page', page: 7 });
    post({ type: 'error', code: 'load' });
    await user.click(button(t.retry));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/&page=7$/);
    });
    post({ type: 'error', code: 'load' });
    await user.click(await within(dialog()).findByRole('button', { name: t.retry }));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toMatch(/\.3&lang=fr$/);
    });
  });

  it('stays when the failure arrives before the window has rendered « ready »', async () => {
    const user = userEvent.setup();
    open([file('a.pdf')]);
    await show(user, 'a.pdf');
    const iframe = await theFrame();
    act(() => {
      post({ type: 'ready' });
      post({ type: 'error', code: 'load' });
    });
    expect(frame()).toBe(iframe);
    expect(dialog().textContent).toContain(t.partial);
  });

  it('does not count a password request as a display', async () => {
    const user = userEvent.setup();
    open([file('a.pdf')]);
    await show(user, 'a.pdf');
    await theFrame();
    post({ type: 'error', code: 'password' });
    post({ type: 'error', code: 'load' });
    expect(frame()).toBeNull();
    expect(dialog().textContent).toContain(t.failed);
  });

  it('starts over with the frame of « Réessayer », not yet shown', async () => {
    const { user } = await displayed();
    post({ type: 'error', code: 'load' });
    await user.click(button(t.retry));
    await waitFor(() => {
      expect(frame()?.getAttribute('src')).toContain('.2&');
    });
    post({ type: 'error', code: 'load' });
    expect(frame()).toBeNull();
    expect(dialog().textContent).toContain(t.failed);
  });

  it('is removed when « Réessayer » learns the file is gone', async () => {
    const { user, api } = await displayed();
    post({ type: 'error', code: 'expired' });
    api.issueDrivePreview.mockRejectedValueOnce(problem(404, 'not-found'));
    await user.click(button(t.retry));
    await waitFor(() => {
      expect(dialog().textContent).toContain(t.gone);
    });
    expect(frame()).toBeNull();
  });

  // Un 404 sur `/d` couvre aussi la menace détectée depuis : la liste, relue, le dit à l'appli.
  it('is removed when the list, read again on « expired », finds a threat', async () => {
    const { image, set } = await displayed();
    set([{ ...image, scan: scan({ status: 'infected', signature: 'S' }), preview: null }]);
    post({ type: 'error', code: 'expired' });
    await waitFor(() => {
      expect(dialog().textContent).toContain(t.refusal.infectedTitle);
    });
    expect(frame()).toBeNull();
  });
});

describe('moving between files', () => {
  const folder = () => [
    file('a.png'),
    file('notes.txt'),
    file('b.pdf'),
    file('virus.png', { scan: scan({ status: 'infected', signature: 'S' }), preview: null }),
    file('c.png'),
  ];

  it('follows the list order, skipping what cannot be previewed', async () => {
    const user = userEvent.setup();
    open(folder());
    await show(user, 'a.png');
    expect(dialog().textContent).toContain('1 sur 3');
    await user.click(button(t.next));
    expect(heading().textContent).toBe('b.pdf');
    expect(dialog().textContent).toContain('2 sur 3');
    await user.click(button(t.next));
    expect(heading().textContent).toBe('c.png');
    await user.click(button(t.previous));
    expect(heading().textContent).toBe('b.pdf');
    await waitFor(() => {
      expect(said()).toBe('b.pdf, 2 sur 3');
    });
    expect(document.activeElement).toBe(button(t.previous));
  });

  it('keeps the unavailable ends focusable, described by the position, and says so', async () => {
    const user = userEvent.setup();
    open(folder());
    await show(user, 'a.png');
    const previous = button(t.previous);
    expect(unavailable(t.previous)).toBe(true);
    expect(previous.hasAttribute('disabled')).toBe(false);
    const described = previous.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(described)?.textContent).toBe('1 sur 3');
    await user.click(previous);
    expect(heading().textContent).toBe('a.png');
    await waitFor(() => {
      expect(said()).toBe(t.first);
    });
    await user.click(button(t.next));
    await user.click(button(t.next));
    expect(unavailable(t.next)).toBe(true);
    await user.keyboard('{ArrowRight}');
    await waitFor(() => {
      expect(said()).toBe(t.last);
    });
    expect(dialog().querySelectorAll('button[disabled]')).toHaveLength(0);
  });

  it('has both ends unavailable with a single previewable file', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('notes.txt')]);
    await show(user, 'a.png');
    expect(unavailable(t.previous)).toBe(true);
    expect(unavailable(t.next)).toBe(true);
  });

  it('reads the arrow keys of the header, not held or modified ones', async () => {
    const user = userEvent.setup();
    open(folder());
    await show(user, 'a.png');
    expect(document.activeElement).toBe(heading());
    await user.keyboard('{ArrowRight}');
    expect(heading().textContent).toBe('b.pdf');
    await user.keyboard('{ArrowLeft}');
    expect(heading().textContent).toBe('a.png');
    for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'repeat']) {
      fireEvent.keyDown(heading(), { key: 'ArrowRight', [modifier]: true });
      expect(heading().textContent).toBe('a.png');
    }
  });

  it('inverts the arrows in a right-to-left document', async () => {
    const user = userEvent.setup();
    open(folder());
    await show(user, 'a.png');
    document.documentElement.dir = 'rtl';
    try {
      await user.keyboard('{ArrowLeft}');
      expect(heading().textContent).toBe('b.pdf');
    } finally {
      document.documentElement.dir = 'ltr';
    }
  });

  it('loads the next pages on « Suivant » until it finds a file', async () => {
    const user = userEvent.setup();
    const { api } = open([file('a.png')], { more: [[file('x.txt')], [file('z.png')]] });
    await show(user, 'a.png');
    expect(dialog().textContent).toContain('1 sur 1 ou plus');
    expect(unavailable(t.next)).toBe(false);
    await user.click(button(t.next));
    await waitFor(() => {
      expect(heading().textContent).toBe('z.png');
    });
    expect(dialog().textContent).toContain('2 sur 2');
    expect(api.listDriveChildren).toHaveBeenCalledTimes(3);
  });

  it('says « Dernier fichier » when the next pages have none', async () => {
    const user = userEvent.setup();
    open([file('a.png')], { more: [[file('x.txt')]] });
    await show(user, 'a.png');
    await user.click(button(t.next));
    await waitFor(() => {
      expect(said()).toBe(t.last);
    });
    expect(heading().textContent).toBe('a.png');
  });

  it('keeps a file that left the list, and moves on from its last rank', async () => {
    const user = userEvent.setup();
    const [a, b, c] = [file('a.png'), file('b.png'), file('c.png')];
    const view = open([a, b, c]);
    await show(user, 'b.png');
    view.set([a, c]);
    await act(() => view.services.queryClient.invalidateQueries());
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /b\.png/, hidden: true })).toBeNull();
    });
    expect(heading().textContent).toBe('b.png');
    await user.click(button(t.next));
    expect(heading().textContent).toBe('c.png');
  });

  it('ignores a ticket that arrives after the file changed', async () => {
    const user = userEvent.setup();
    const [a, b] = [file('a.png'), file('b.png')];
    const late: (() => void)[] = [];
    const view: ReturnType<typeof open> = open([a, b], {
      api: {
        issueDrivePreview: vi.fn((nodeId: string) => {
          const link = view.link(nodeId);
          if (nodeId === b.nodeId) return Promise.resolve(link);
          return new Promise<PreviewLink>((resolve) => {
            late.push(() => {
              resolve(link);
            });
          });
        }),
      },
    });
    await show(user, 'a.png');
    await user.click(button(t.next));
    const iframe = await theFrame();
    await act(async () => {
      for (const resolve of late) resolve();
      await Promise.resolve();
    });
    expect(frame()).toBe(iframe);
    expect(iframe.getAttribute('src')).toContain(b.nodeId);
  });
});

describe('focus', () => {
  it('starts on the title and never goes to the frame at opening', async () => {
    const user = userEvent.setup();
    open([file('a.png')]);
    await show(user, 'a.png');
    await theFrame();
    load();
    post({ type: 'ready' });
    expect(document.activeElement).toBe(heading());
  });

  it('goes to the frame when a password is asked at the first opening', async () => {
    const user = userEvent.setup();
    open([file('a.pdf')]);
    await show(user, 'a.pdf');
    const iframe = await theFrame();
    post({ type: 'error', code: 'password' });
    expect(document.activeElement).toBe(iframe);
  });

  it('returns to the frame after a « next » asked by the page', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    (await theFrame()).focus();
    post({ type: 'next' });
    expect(document.activeElement).toBe(heading());
    await waitFor(() => {
      expect(frame()?.title).toBe('b.png');
    });
    post({ type: 'ready' });
    expect(document.activeElement).toBe(frame());
  });

  it('leaves the focus where it went in the meantime', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    (await theFrame()).focus();
    post({ type: 'next' });
    await waitFor(() => {
      expect(frame()?.title).toBe('b.png');
    });
    button(t.close).focus();
    post({ type: 'ready' });
    expect(document.activeElement).toBe(button(t.close));
  });

  it('goes to the title when the focused frame is removed', async () => {
    const user = userEvent.setup();
    open([file('a.png')]);
    await show(user, 'a.png');
    (await theFrame()).focus();
    post({ type: 'error', code: 'load' });
    expect(document.activeElement).toBe(heading());
  });

  it.each([
    ['« Fermer »', async (user: ReturnType<typeof userEvent.setup>) => user.click(button(t.close))],
    [
      'Échap',
      () => {
        // Le navigateur ferme le <dialog> natif, qui émet « close ».
        act(() => {
          (dialog() as HTMLDialogElement).close();
        });
        return Promise.resolve();
      },
    ],
  ])('gives the focus back to the originating row on %s, after moving on', async (_name, close) => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    await user.click(button(t.next));
    await close(user);
    expect(queryDialog()).toBeNull();
    expect(document.activeElement).toBe(await rowButton('a.png'));
  });

  it('gives it back to the actions button when opened from the menu', async () => {
    const user = userEvent.setup();
    open([file('a.png')]);
    await user.click(await rowButton('Actions pour a.png'));
    await user.click(screen.getByRole('menuitem', { name: t.open }));
    await user.click(button(t.close));
    expect(document.activeElement).toBe(await rowButton('Actions pour a.png'));
  });

  it('gives it to the folder title when the row is gone', async () => {
    const user = userEvent.setup();
    const view = open([file('a.png')]);
    await show(user, 'a.png');
    view.set([]);
    await act(() => view.services.queryClient.invalidateQueries());
    await waitFor(() => {
      expect(screen.queryByRole('rowheader', { name: /a\.png/, hidden: true })).toBeNull();
    });
    await user.click(button(t.close));
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
  });
});

describe('reasons', () => {
  const panel = () => within(dialog()).getByRole('heading', { level: 3 }).textContent;
  const reasonOfDownload = () =>
    document.getElementById(button(fr.drive.download).getAttribute('aria-describedby') ?? '')
      ?.textContent;

  it.each([
    ['format', t.refusal.formatTitle, t.refusal.formatText],
    ['too-large', t.refusal.tooLargeTitle, 'PDF : 200'],
    ['too-large', t.refusal.tooLargeTitle, 'Textes : 2'],
    ['disabled', t.refusal.unavailableTitle, t.refusal.disabledText],
  ])('reads the reason %s in the 422 of the server', async (reason, title, text) => {
    const user = userEvent.setup();
    const { api } = open([file('notes.txt')], {
      api: {
        issueDrivePreview: vi.fn(() => Promise.reject(problem(422, 'preview-unavailable', reason))),
      },
    });
    await show(user, 'notes.txt');
    await within(dialog()).findByRole('heading', { level: 3 });
    expect(panel()).toBe(title);
    expect(dialog().textContent).toContain(text);
    expect(frame()).toBeNull();
    expect(unavailable(fr.drive.download)).toBe(false);
    expect(api.issueDrivePreview).toHaveBeenCalledTimes(1);
    // Fichier non prévisualisable : pas de position. À l'ouverture, seul le refus est annoncé.
    expect(dialog().textContent).not.toMatch(/\d sur \d/);
    await waitFor(() => {
      expect(said()).toBe(title);
    });
  });

  it.each([
    [
      'pending, mine',
      scan({ status: 'pending' }),
      t.refusal.pendingTitle,
      t.refusal.pendingText,
      null,
    ],
    [
      'pending, someone else',
      scan({ status: 'pending', mine: false }),
      t.refusal.pendingTitle,
      t.refusal.pendingText,
      fr.drive.scan.reason.uploaderOnly,
    ],
    [
      'infected',
      scan({ status: 'infected', signature: 'Win.Test.EICAR' }),
      t.refusal.infectedTitle,
      'Win.Test.EICAR',
      fr.drive.scan.reason.infected,
    ],
    [
      'encrypted, mine',
      scan({ status: 'unscannable', reason: 'encrypted' }),
      t.refusal.unavailableTitle,
      fr.drive.scan.encrypted,
      fr.drive.scan.reason.releaseFirst,
    ],
    [
      'bomb, someone else',
      scan({ status: 'unscannable', reason: 'bomb', mine: false }),
      t.refusal.unavailableTitle,
      fr.drive.scan.bomb,
      fr.drive.scan.reason.unscannable,
    ],
    [
      'released',
      scan({ status: 'unscannable', reason: 'encrypted', released: true }),
      t.refusal.unavailableTitle,
      t.refusal.releasedText,
      null,
    ],
    [
      'too large to scan, someone else',
      scan({ status: 'unscannable', reason: 'too_large', mine: false }),
      t.refusal.unavailableTitle,
      fr.drive.scan.tooLarge,
      fr.drive.scan.reason.uploaderOnlyAlways,
    ],
  ])('explains a file %s without asking for a ticket', async (_n, info, title, text, why) => {
    const user = userEvent.setup();
    const { api } = open([file('a.png', { scan: info, preview: null })]);
    await show(user, 'a.png');
    expect(panel()).toBe(title);
    expect(dialog().textContent).toContain(text);
    expect(dialog().textContent).not.toContain(fr.drive.scan.infectedLead);
    expect(frame()).toBeNull();
    expect(api.issueDrivePreview).not.toHaveBeenCalled();
    expect(unavailable(fr.drive.download)).toBe(why !== null);
    expect(button(fr.drive.download).hasAttribute('disabled')).toBe(false);
    if (why !== null) {
      expect(reasonOfDownload()).toBe(why);
      await user.click(button(fr.drive.download));
      expect(api.issueDriveDownload).not.toHaveBeenCalled();
    }
    // « Libérer pour moi » reste dans le menu de la ligne.
    expect(within(dialog()).queryByRole('button', { name: fr.drive.scan.release })).toBeNull();
  });

  it.each([
    ['clean', scan({ status: 'clean' })],
    ['protected here', scan({ status: 'unscannable', reason: 'protected' })],
  ])('explains a %s document with a password, without the editor', async (_n, info) => {
    const user = userEvent.setup();
    open([file('Contrat.docx', { locked: true, scan: info, preview: null, type: 'document' })], {
      officeEnabled: true,
      api: {
        issueDrivePreview: vi.fn(() =>
          Promise.reject(problem(422, 'preview-unavailable', 'format')),
        ),
      },
    });
    await show(user, 'Contrat.docx');
    await within(dialog()).findByRole('heading', { level: 3 });
    expect(panel()).toBe(t.refusal.protectedTitle);
    expect(dialog().textContent).toContain(t.refusal.protectedDocumentText);
  });

  it('asks before downloading a threat the administration released', async () => {
    const user = userEvent.setup();
    const { api } = open([
      file('a.png', {
        scan: scan({ status: 'infected', signature: 'S', released: true }),
        preview: null,
      }),
    ]);
    await show(user, 'a.png');
    await user.click(button(fr.drive.download));
    const confirm = screen.getByRole('dialog', { name: fr.drive.scan.warnDialog.title });
    expect(api.issueDriveDownload).not.toHaveBeenCalled();
    await user.click(
      within(confirm).getByRole('button', { name: fr.drive.scan.warnDialog.confirm }),
    );
    await waitFor(() => {
      expect(downloads).toHaveLength(1);
    });
    expect(screen.getByRole('dialog', { name: 'a.png' })).toBeTruthy();
  });

  it.each([
    ['file-infected', t.refusal.infectedTitle, fr.drive.scan.reason.infected],
    ['file-unscannable', t.refusal.unavailableTitle, fr.drive.scan.reason.releaseFirst],
    ['scan-pending', t.refusal.pendingTitle, null],
  ])('lets a 409 %s win over a stale reading of the list', async (slug, title, why) => {
    const user = userEvent.setup();
    const { api } = open([file('a.png')], {
      api: {
        issueDrivePreview: vi.fn(() => Promise.reject(problem(409, slug))),
      },
    });
    await show(user, 'a.png');
    await within(dialog()).findByRole('heading', { level: 3 });
    expect(panel()).toBe(title);
    expect(frame()).toBeNull();
    expect(unavailable(fr.drive.download)).toBe(why !== null);
    if (why !== null) expect(reasonOfDownload()).toBe(why);
    // La liste est relue.
    await waitFor(() => {
      expect(api.listDriveChildren.mock.calls.length).toBeGreaterThan(1);
    });
  });

  it('shows the preview once the pending scan is sound, and says so, without moving the focus', async () => {
    const user = userEvent.setup();
    const pending = file('a.png', { scan: scan({ status: 'pending' }), preview: null });
    const view = open([pending]);
    await show(user, 'a.png');
    button(t.close).focus();
    view.set([{ ...pending, scan: scan(), preview: 'image' }]);
    await act(() => view.services.queryClient.invalidateQueries());
    await theFrame();
    await waitFor(() => {
      expect(said()).toBe(t.scanDone);
    });
    expect(document.activeElement).toBe(button(t.close));
  });

  it('adds the refusal title to the name after a change of file', async () => {
    const user = userEvent.setup();
    const [a, b] = [file('a.png'), file('b.png')];
    const view: ReturnType<typeof open> = open([a, b], {
      api: {
        issueDrivePreview: vi.fn((nodeId: string) =>
          nodeId === b.nodeId
            ? Promise.reject(problem(422, 'preview-unavailable', 'too-large'))
            : Promise.resolve(view.link(nodeId)),
        ),
      },
    });
    await show(user, 'a.png');
    await user.click(button(t.next));
    await waitFor(() => {
      expect(said()).toBe(`b.png, ${t.refusal.tooLargeTitle}`);
    });
  });

  it('says a file is gone, reads the list again and withdraws the download', async () => {
    const user = userEvent.setup();
    const { api } = open([file('a.png')], {
      api: { issueDrivePreview: vi.fn(() => Promise.reject(problem(404, 'not-found'))) },
    });
    await show(user, 'a.png');
    await within(dialog()).findAllByText(t.gone);
    expect(unavailable(fr.drive.download)).toBe(true);
    await waitFor(() => {
      expect(api.listDriveChildren.mock.calls.length).toBeGreaterThan(1);
    });
  });

  it.each([
    [problem(429, 'rate-limited'), fr.problems['rate-limited']],
    [problem(503, 'unavailable'), fr.problems.unavailable],
    [new ApiError(0, '/problems/network'), fr.problems.network],
  ])('shows another API error with « Réessayer », without retrying alone', async (error, text) => {
    const user = userEvent.setup();
    const issueDrivePreview = vi.fn(() => Promise.reject(error));
    open([file('a.png')], { api: { issueDrivePreview } });
    await show(user, 'a.png');
    await within(dialog()).findAllByText(text);
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    expect(issueDrivePreview).toHaveBeenCalledTimes(1);
    await user.click(button(t.retry));
    expect(issueDrivePreview).toHaveBeenCalledTimes(2);
  });
});

describe('download', () => {
  it('starts the download and stays open, the focus on the button', async () => {
    const user = userEvent.setup();
    const [a] = [file('a.png')];
    const { api } = open([a]);
    await show(user, 'a.png');
    await user.click(button(fr.drive.download));
    expect(api.issueDriveDownload).toHaveBeenCalledWith(a.nodeId);
    expect(downloads).toEqual(['/api/v1/drive/downloads/t.abc']);
    expect(document.activeElement).toBe(button(fr.drive.download));
  });

  it('leads to the editor from a text only', async () => {
    const user = userEvent.setup();
    const readDriveText = vi.fn(() => new Promise<never>(() => undefined));
    const text = file('notes.txt', { preview: 'text', type: 'text' });
    open([file('a.png'), text], { api: { readDriveText } });
    await show(user, 'a.png');
    expect(within(dialog()).queryByRole('button', { name: fr.drive.text.edit })).toBeNull();
    await user.click(button(t.next));
    await user.click(button(fr.drive.text.edit));
    await waitFor(() => {
      expect(readDriveText).toHaveBeenCalledWith(text.nodeId);
    });
  });

  it('shows a failure inside the window', async () => {
    const user = userEvent.setup();
    open([file('a.png')], {
      api: { issueDriveDownload: vi.fn(() => Promise.reject(problem(429, 'rate-limited'))) },
    });
    await show(user, 'a.png');
    await user.click(button(fr.drive.download));
    expect((await within(dialog()).findByRole('alert')).textContent).toContain(
      fr.problems['rate-limited'],
    );
  });
});

describe('offline', () => {
  it('waits for the network, then opens', async () => {
    const user = userEvent.setup();
    const { api } = open([file('a.png'), file('b.png')]);
    await rowButton('a.png');
    setOnline(false);
    await show(user, 'a.png');
    expect(dialog().textContent).toContain(t.offline);
    for (const name of [t.previous, t.next, fr.drive.download]) {
      expect(unavailable(name)).toBe(true);
    }
    expect(unavailable(t.close)).toBe(false);
    expect(api.issueDrivePreview).not.toHaveBeenCalled();
    setOnline(true);
    await theFrame();
  });

  it('keeps what is shown, ignores the failure of the page, then offers « Réessayer »', async () => {
    const user = userEvent.setup();
    const { api } = open([file('a.pdf')]);
    await show(user, 'a.pdf');
    const iframe = await theFrame();
    post({ type: 'ready' });
    setOnline(false);
    expect(within(dialog()).getAllByText(t.offlineShown).length).toBeGreaterThan(0);
    post({ type: 'error', code: 'load' });
    expect(frame()).toBe(iframe);
    expect(within(dialog()).queryByRole('button', { name: t.retry })).toBeNull();
    setOnline(true);
    await user.click(button(t.retry));
    await waitFor(() => {
      expect(api.issueDrivePreview).toHaveBeenCalledTimes(2);
    });
  });
});

describe('accessibility', () => {
  it('has no violation with a file shown', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    await theFrame();
    load();
    expect(await axeViolations()).toEqual([]);
  });

  it('has no violation on a refusal', async () => {
    const user = userEvent.setup();
    open([file('a.png', { scan: scan({ status: 'infected', signature: 'S' }), preview: null })]);
    await show(user, 'a.png');
    expect(await axeViolations()).toEqual([]);
  });

  it('has no violation on a failure', async () => {
    const user = userEvent.setup();
    open([file('a.png')]);
    await show(user, 'a.png');
    await theFrame();
    post({ type: 'error', code: 'load' });
    expect(await axeViolations()).toEqual([]);
  });
});

describe('review round 1', () => {
  const invalidate = (view: ReturnType<typeof open>) =>
    act(() => view.services.queryClient.invalidateQueries());

  it('removes the frame when the file on screen turns out infected', async () => {
    const user = userEvent.setup();
    const a = file('a.png');
    const view = open([a]);
    await show(user, 'a.png');
    await theFrame();
    load();
    post({ type: 'ready' });
    view.set([{ ...a, scan: scan({ status: 'infected', signature: 'S' }), preview: null }]);
    await invalidate(view);
    await within(dialog()).findByRole('heading', { level: 3, name: t.refusal.infectedTitle });
    expect(frame()).toBeNull();
    expect(unavailable(fr.drive.download)).toBe(true);
  });

  it('counts the loads of each frame apart', async () => {
    const user = userEvent.setup();
    open([file('a.png'), file('b.png')]);
    await show(user, 'a.png');
    await theFrame();
    load();
    await user.click(button(t.next));
    await waitFor(() => {
      expect(frame()?.title).toBe('b.png');
    });
    load();
    expect(queryDialog()).not.toBeNull();
  });

  it('leaves the keys of a dialog opened above it alone', async () => {
    const user = userEvent.setup();
    const released = scan({ status: 'infected', signature: 'S', released: true });
    open([file('v.png', { scan: released, preview: null }), file('b.png')]);
    await show(user, 'v.png');
    await user.click(button(fr.drive.download));
    const confirm = screen.getByRole('dialog', { name: fr.drive.scan.warnDialog.title });
    fireEvent.keyDown(within(confirm).getByRole('button', { name: fr.common.dialog.cancel }), {
      key: 'ArrowRight',
    });
    expect(screen.getByRole('dialog', { name: 'v.png' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'b.png' })).toBeNull();
  });

  it('keeps the viewer when a later reading of the folder fails', async () => {
    const user = userEvent.setup();
    let fail: ApiError | null = null;
    const getDriveNode = vi.fn(() =>
      fail === null ? Promise.resolve({ ...root, path: [] }) : Promise.reject(fail),
    );
    const view = open([file('a.png')], { api: { getDriveNode } });
    await show(user, 'a.png');
    const iframe = await theFrame();
    fail = problem(429, 'rate-limited');
    await invalidate(view);
    await waitFor(() => {
      expect(view.services.queryClient.isFetching()).toBe(0);
    });
    expect(frame()).toBe(iframe);
    fail = problem(404, 'not-found');
    await invalidate(view);
    await screen.findByText(fr.drive.folderNotFound);
    expect(queryDialog()).toBeNull();
  });

  it('keeps a download, running or failed, with the file it belongs to', async () => {
    const user = userEvent.setup();
    const [a, b] = [file('a.png'), file('b.png')];
    let fail: () => void = () => undefined;
    const issueDriveDownload = vi.fn((nodeId: string) =>
      nodeId === a.nodeId
        ? new Promise<{ url: string; expiresAt: string }>((_resolve, reject) => {
            fail = () => {
              reject(problem(409, 'file-infected'));
            };
          })
        : Promise.resolve({ url: '/api/v1/drive/downloads/t.b', expiresAt: NOW }),
    );
    open([a, b], { api: { issueDriveDownload } });
    await show(user, 'a.png');
    await user.click(button(fr.drive.download));
    expect(unavailable(fr.drive.download)).toBe(true);
    await user.click(button(t.next));
    expect(unavailable(fr.drive.download)).toBe(false);
    await act(async () => {
      fail();
      await Promise.resolve();
    });
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    await user.click(button(fr.drive.download));
    expect(downloads).toEqual(['/api/v1/drive/downloads/t.b']);
  });

  it('offers « Réessayer » when a scan-pending refusal outlives the list', async () => {
    const user = userEvent.setup();
    const a = file('a.png');
    let pending = true;
    const view: ReturnType<typeof open> = open([a], {
      api: {
        issueDrivePreview: vi.fn((nodeId: string) =>
          pending
            ? Promise.reject(problem(409, 'scan-pending'))
            : Promise.resolve(view.link(nodeId)),
        ),
      },
    });
    await show(user, 'a.png');
    const retry = await within(dialog()).findByRole('button', { name: t.retry });
    pending = false;
    await user.click(retry);
    await theFrame();
  });

  it('lets « Précédent » abandon the search of the next pages', async () => {
    const user = userEvent.setup();
    const [a, b] = [file('a.png'), file('b.png')];
    let answer: () => void = () => undefined;
    const listDriveChildren = vi.fn((_id: string, cursor?: string) =>
      cursor === undefined
        ? Promise.resolve({ items: [a, b], next: '1' })
        : new Promise<{ items: DriveNode[]; next: null }>((resolve) => {
            answer = () => {
              resolve({ items: [file('z.png')], next: null });
            };
          }),
    );
    open([a, b], { api: { listDriveChildren } });
    await show(user, 'b.png');
    await user.click(button(t.next));
    await user.click(button(t.previous));
    expect(heading().textContent).toBe('a.png');
    await act(async () => {
      answer();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(dialog().textContent).toContain('1 sur 3');
    });
    expect(heading().textContent).toBe('a.png');
  });

  it('keeps the closed list of error codes while offline', async () => {
    const user = userEvent.setup();
    open([file('a.pdf')]);
    await show(user, 'a.pdf');
    await theFrame();
    post({ type: 'ready' });
    setOnline(false);
    post({ type: 'error', code: 'autre' });
    post({ type: 'error' });
    setOnline(true);
    expect(within(dialog()).queryByRole('button', { name: t.retry })).toBeNull();
  });

  it.each([
    ['notes.txt', 1],
    ['a.png', 2],
  ])('reads the list again after a 422 only if it was wrong (%s)', async (name, reads) => {
    const user = userEvent.setup();
    const { api } = open([file(name)], {
      api: {
        issueDrivePreview: vi.fn(() =>
          Promise.reject(problem(422, 'preview-unavailable', 'format')),
        ),
      },
    });
    await show(user, name);
    await within(dialog()).findByRole('heading', { level: 3 });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(api.listDriveChildren).toHaveBeenCalledTimes(reads);
  });

  it('says why the buttons are greyed out, offline with a known refusal', async () => {
    const user = userEvent.setup();
    open([file('v.png', { scan: scan({ status: 'infected', signature: 'S' }), preview: null })]);
    await rowButton('v.png');
    setOnline(false);
    await show(user, 'v.png');
    expect(dialog().textContent).toContain(t.offlineKnown);
    for (const name of [t.previous, t.next, fr.drive.download]) {
      const described = button(name).getAttribute('aria-describedby') ?? '';
      expect(
        described
          .split(' ')
          .map((id) => document.getElementById(id)?.textContent)
          .join(' '),
      ).toContain(t.offlineKnown);
    }
    await waitFor(() => {
      expect(said()).toBe(`${t.refusal.infectedTitle} ${t.offlineKnown}`);
    });
  });
});
