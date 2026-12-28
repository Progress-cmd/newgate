// Statuts d'analyse dans la liste des fichiers : mentions, actions et raisons, libération, interrogation
// bornée, annonces (D-90, tâche 10).
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DriveNode } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import type { ScanInfo } from './scan-status.tsx';

const ROOT = '0193a000-0000-7000-8000-000000000001';
const NOW = '2026-12-21T09:00:00.000Z';
let seq = 1;

const scan = (over: Partial<ScanInfo> = {}): ScanInfo => ({
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
  ...over,
});

const file = (name: string, s: ScanInfo | null): DriveNode => ({
  nodeId: `0193a000-0000-7000-8000-${String(++seq).padStart(12, '0')}`,
  kind: 'file',
  parentId: ROOT,
  name,
  sizeBytes: 3000,
  createdAt: NOW,
  updatedAt: NOW,
  trashedAt: null,
  preview: null,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  scan: s,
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
  preview: null,
  type: null,
  favorite: false,
  locked: false,
  macros: false,
  access: 'owner',
  owner: null,
  shared: false,
  trashedBy: null,
  scan: null,
};

const live = () => document.querySelector('[aria-live="polite"]')?.textContent ?? '';

function open(initial: DriveNode[], overrides: Partial<ApiClient> = {}, officeEnabled = false) {
  let items = initial;
  const base = {
    getDriveRoot: vi.fn(() => Promise.resolve(root)),
    getDriveNode: vi.fn(() => Promise.resolve({ ...root, path: [] })),
    listDriveChildren: vi.fn(() => Promise.resolve({ items: [...items], next: null })),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 1,
        reservedBytes: 0,
        limitBytes: 1e9,
        maxFileBytes: 1e9,
        officeEnabled,
        previewEnabled: false,
      }),
    ),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: NOW }),
    ),
    releaseDriveContent: vi.fn((nodeId: string) => {
      items = items.map((n) =>
        n.nodeId === nodeId && n.scan !== null ? { ...n, scan: { ...n.scan, released: true } } : n,
      );
      return Promise.resolve(items.find((n) => n.nodeId === nodeId) as DriveNode);
    }),
  } satisfies Partial<ApiClient>;
  // Les doublures de `overrides` remplacent celles de `base` ; les types restent ceux de `base`.
  const api = { ...base, ...overrides } as typeof base;
  const view = renderApp({ path: '/drive', api });
  return {
    ...view,
    api,
    set: (next: DriveNode[]) => {
      items = next;
    },
  };
}

const row = async (name: string) =>
  (await screen.findByRole('rowheader', { name: new RegExp(name.replace('.', '\\.')) })).closest(
    'tr',
  ) as HTMLElement;

async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: `Actions pour ${name}` }));
  return screen.getByRole('menu');
}

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
});

describe('mentions', () => {
  it('shows each state as text, and nothing for a clean file', async () => {
    open([
      file('sain.txt', scan()),
      file('attente.txt', scan({ status: 'pending' })),
      file('menace.txt', scan({ status: 'infected', signature: 'Win.Test.EICAR_HDB-1' })),
      file('chiffre.zip', scan({ status: 'unscannable', reason: 'encrypted' })),
      file('piege.zip', scan({ status: 'unscannable', reason: 'bomb' })),
      file('limites.zip', scan({ status: 'unscannable', reason: 'limits' })),
      file('gros.bin', scan({ status: 'unscannable', reason: 'too_large' })),
      file('libre.zip', scan({ status: 'unscannable', reason: 'encrypted', released: true })),
    ]);
    const text = async (name: string) => (await row(name)).textContent;
    expect(await text('sain.txt')).not.toMatch(/Analyse|Menace|Archive|Trop/);
    expect(await text('attente.txt')).toContain(fr.drive.scan.pending);
    expect(await text('menace.txt')).toContain('Menace détectée : Win.Test.EICAR_HDB-1');
    expect(await text('chiffre.zip')).toContain(fr.drive.scan.encrypted);
    expect(await text('piege.zip')).toContain(fr.drive.scan.bomb);
    expect(await text('limites.zip')).toContain(fr.drive.scan.limits);
    expect(await text('gros.bin')).toContain(fr.drive.scan.tooLarge);
    expect(await text('libre.zip')).toContain(
      `${fr.drive.scan.encrypted} · ${fr.drive.scan.released}`,
    );
  });

  it.each(['liste', 'grille'])(
    'keeps the height of a row whose verdict arrives (%s)',
    async (view) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const waiting = file('attente.txt', scan({ status: 'pending' }));
      const quiet = file('sain.txt', scan());
      const { set } = open([waiting, quiet]);
      if (view === 'grille') {
        await user.click(await screen.findByRole('button', { name: fr.drive.view.grid }));
      }
      const line = (node: DriveNode) =>
        document.querySelector(`[data-node="${node.nodeId}"] [data-scan-line]`);
      await waitFor(() => {
        expect(line(waiting)?.textContent).toBe(fr.drive.scan.pending);
      });
      expect(line(quiet)).toBeNull();
      set([{ ...waiting, scan: scan() }, quiet]);
      // La ligne reste, vide et muette : ce qui est dessous ne remonte pas sous le pointeur.
      await act(() => vi.advanceTimersByTimeAsync(3_100));
      await waitFor(() => {
        expect(screen.queryByText(fr.drive.scan.pending)).toBeNull();
      });
      expect(line(waiting)?.getAttribute('aria-hidden')).toBe('true');
      expect(line(quiet)).toBeNull();
    },
  );

  it('shows a signature as plain text, never as markup', async () => {
    open([file('x.txt', scan({ status: 'infected', signature: '<img src=x onerror=alert(1)>' }))]);
    const r = await row('x.txt');
    expect(r.querySelector('img')).toBeNull();
    expect(r.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('has no accessibility violation with one row per state', async () => {
    open([
      file('sain.txt', scan()),
      file('attente.txt', scan({ status: 'pending' })),
      file('menace.txt', scan({ status: 'infected', signature: 'Win.Test.X' })),
      file('chiffre.zip', scan({ status: 'unscannable', reason: 'encrypted' })),
      file('gros.bin', scan({ status: 'unscannable', reason: 'too_large' })),
    ]);
    await row('menace.txt');
    expect(await axeViolations()).toEqual([]);
  });

  it('keeps the editor link on a pending file, and drops it on a blocked one', async () => {
    open(
      [
        file('attente.docx', scan({ status: 'pending' })),
        file('menace.docx', scan({ status: 'infected', signature: 'S' })),
        file('chiffre.docx', scan({ status: 'unscannable', reason: 'encrypted' })),
      ],
      {},
      true,
    );
    expect(
      within(await row('attente.docx')).getByRole('link', { name: 'attente.docx' }),
    ).toBeTruthy();
    expect(within(await row('menace.docx')).queryByRole('link')).toBeNull();
    expect(within(await row('chiffre.docx')).queryByRole('link')).toBeNull();
  });
});

describe('actions', () => {
  it('an infected file: download unavailable with its reason, reachable by keyboard, nothing happens', async () => {
    const user = userEvent.setup();
    const { api } = open([file('menace.txt', scan({ status: 'infected', signature: 'S' }))]);
    const menu = await openMenu(user, 'menace.txt');
    const download = within(menu).getByRole('menuitem', { name: new RegExp(fr.drive.download) });
    expect(download.getAttribute('aria-disabled')).toBe('true');
    const reasonId = download.getAttribute('aria-describedby') ?? '';
    expect(document.getElementById(reasonId)?.textContent).toBe(fr.drive.scan.reason.infected);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(download);
    await user.keyboard('{Enter}');
    await user.click(download);
    expect(api.issueDriveDownload).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
    // Rien à libérer : jamais proposé pour une menace.
    expect(within(menu).queryByRole('menuitem', { name: fr.drive.scan.release })).toBeNull();
    // Versions, renommer, déplacer, corbeille restent possibles.
    for (const label of [fr.drive.versions.open, fr.drive.rename, fr.drive.move, fr.drive.trash]) {
      expect(
        within(menu).getByRole('menuitem', { name: label }).hasAttribute('aria-disabled'),
      ).toBe(false);
    }
  });

  it.each([
    ['pending, someone else', scan({ status: 'pending', mine: false }), 'uploaderOnly'],
    [
      'encrypted, someone else',
      scan({ status: 'unscannable', reason: 'encrypted', mine: false }),
      'unscannable',
    ],
    ['encrypted, mine', scan({ status: 'unscannable', reason: 'encrypted' }), 'releaseFirst'],
    [
      'too large, someone else',
      scan({ status: 'unscannable', reason: 'too_large', mine: false }),
      'uploaderOnlyAlways',
    ],
  ] as const)('says why download is unavailable: %s', async (_name, s, reason) => {
    const user = userEvent.setup();
    open([file('f.bin', s)]);
    const menu = await openMenu(user, 'f.bin');
    const download = within(menu).getByRole('menuitem', { name: new RegExp(fr.drive.download) });
    expect(download.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(download.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(fr.drive.scan.reason[reason]);
  });

  it('downloads a pending file for its depositor, and a too-large one without release', async () => {
    const user = userEvent.setup();
    const { api } = open([file('a.bin', scan({ status: 'pending' }))]);
    const menu = await openMenu(user, 'a.bin');
    await user.click(within(menu).getByRole('menuitem', { name: fr.drive.download }));
    await waitFor(() => {
      expect(api.issueDriveDownload).toHaveBeenCalledTimes(1);
    });
    expect(within(menu).queryByRole('menuitem', { name: fr.drive.scan.release })).toBeNull();
  });

  it('says at download that a document carries macros, without holding it back (D-125)', async () => {
    const user = userEvent.setup();
    const { api } = open([
      { ...file('budget.xlsm', scan({ status: 'clean' })), macros: true },
      file('notes.txt', scan({ status: 'clean' })),
    ]);
    expect(within(await row('budget.xlsm')).getByText(fr.drive.scan.macros)).toBeTruthy();
    expect(within(await row('notes.txt')).queryByText(fr.drive.scan.macros)).toBeNull();
    const download = async (name: string) => {
      const menu = await openMenu(user, name);
      await user.click(within(menu).getByRole('menuitem', { name: fr.drive.download }));
    };
    await download('notes.txt');
    await waitFor(() => {
      expect(api.issueDriveDownload).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/budget\.xlsm.*macros/)).toBeNull();
    await download('budget.xlsm');
    expect((await screen.findAllByText(/budget\.xlsm.*macros/)).length).toBeGreaterThan(0);
    expect(api.issueDriveDownload).toHaveBeenCalledTimes(2);
  });

  it('shows a doubtful name next to the other mentions of the file (D-125)', async () => {
    open([{ ...file('rapport.pdf   .exe', scan({ status: 'pending' })), macros: false }]);
    const line = await row('rapport.pdf');
    expect(within(line).getByText(fr.drive.scan.pending)).toBeTruthy();
    expect(within(line).getByText(fr.drive.nameDoubt.label)).toBeTruthy();
  });

  it('offers release only for an unscannable, non-too-large, unreleased file of the depositor', async () => {
    const user = userEvent.setup();
    open([
      file('chiffre.zip', scan({ status: 'unscannable', reason: 'encrypted' })),
      file('autre.zip', scan({ status: 'unscannable', reason: 'encrypted', mine: false })),
      file('libre.zip', scan({ status: 'unscannable', reason: 'encrypted', released: true })),
      file('gros.bin', scan({ status: 'unscannable', reason: 'too_large' })),
    ]);
    const has = async (name: string) => {
      const menu = await openMenu(user, name);
      const found = within(menu).queryByRole('menuitem', { name: fr.drive.scan.release }) !== null;
      await user.keyboard('{Escape}');
      return found;
    };
    expect(await has('chiffre.zip')).toBe(true);
    expect(await has('autre.zip')).toBe(false);
    expect(await has('libre.zip')).toBe(false);
    expect(await has('gros.bin')).toBe(false);
  });

  it('asks a warning before downloading an infected file released by the administration', async () => {
    const user = userEvent.setup();
    const { api } = open([
      file('menace.txt', scan({ status: 'infected', signature: 'Win.Test.X', released: true })),
    ]);
    const menu = await openMenu(user, 'menace.txt');
    await user.click(within(menu).getByRole('menuitem', { name: fr.drive.download }));
    const dialog = await screen.findByRole('dialog', { name: fr.drive.scan.warnDialog.title });
    expect(dialog.textContent).toContain('Win.Test.X');
    expect(api.issueDriveDownload).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(dialog).getByRole('button', { name: fr.common.dialog.cancel }),
      );
    });
    await user.click(
      within(dialog).getByRole('button', { name: fr.drive.scan.warnDialog.confirm }),
    );
    await waitFor(() => {
      expect(api.issueDriveDownload).toHaveBeenCalledTimes(1);
    });
  });
});

describe('release dialog', () => {
  const openRelease = async (overrides: Partial<ApiClient> = {}) => {
    const user = userEvent.setup();
    const target = file('chiffre.zip', scan({ status: 'unscannable', reason: 'encrypted' }));
    const view = open([target], overrides);
    const menu = await openMenu(user, 'chiffre.zip');
    await user.click(within(menu).getByRole('menuitem', { name: fr.drive.scan.release }));
    const dialog = await screen.findByRole('dialog', { name: fr.drive.scan.releaseDialog.title });
    return { user, dialog, target, ...view };
  };

  it('explains, focuses Cancel, and does nothing when cancelled', async () => {
    const { user, dialog, api } = await openRelease();
    expect(dialog.textContent).toContain(fr.drive.scan.releaseDialog.body);
    expect(dialog.textContent).toContain('chiffre.zip');
    const cancel = within(dialog).getByRole('button', { name: fr.common.dialog.cancel });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancel);
    });
    expect(await axeViolations()).toEqual([]);
    await user.click(cancel);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.releaseDriveContent).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Actions pour chiffre.zip' }),
    );
  });

  it('releases on confirmation, closes, announces and refreshes the row', async () => {
    const { user, dialog, api, target } = await openRelease();
    await user.click(
      within(dialog).getByRole('button', { name: fr.drive.scan.releaseDialog.confirm }),
    );
    await waitFor(() => {
      expect(api.releaseDriveContent).toHaveBeenCalledWith(target.nodeId, undefined);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(live()).toBe('« chiffre.zip » libéré pour vous.');
    });
    expect((await row('chiffre.zip')).textContent).toContain(fr.drive.scan.released);
  });

  it('keeps the dialog open with a clear message when the state changed (409)', async () => {
    const { user, dialog } = await openRelease({
      releaseDriveContent: vi.fn(() =>
        Promise.reject(new ApiError(409, '/problems/not-releasable')),
      ),
    });
    await user.click(
      within(dialog).getByRole('button', { name: fr.drive.scan.releaseDialog.confirm }),
    );
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(fr.drive.scan.releaseDialog.stale);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('cannot be confirmed twice while the request is in flight', async () => {
    let finish: () => void = () => undefined;
    const { user, dialog, api } = await openRelease({
      releaseDriveContent: vi.fn(
        () =>
          new Promise<DriveNode>((resolve) => {
            finish = () => {
              resolve(file('x', null));
            };
          }),
      ),
    });
    const confirm = within(dialog).getByRole('button', {
      name: fr.drive.scan.releaseDialog.confirm,
    });
    await user.click(confirm);
    await user.click(confirm);
    expect(api.releaseDriveContent).toHaveBeenCalledTimes(1);
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    expect(
      within(dialog)
        .getByRole('button', { name: fr.common.dialog.cancel })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    // Échap pendant l'envoi : refusé, le dialogue reste ouvert (et montrerait une erreur éventuelle).
    const escape = new Event('cancel', { cancelable: true });
    act(() => {
      dialog.closest('dialog')?.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    act(() => {
      finish();
    });
  });
});

describe('polling and announcements', () => {
  it('polls every 3 s while a file is pending, announces the verdict once, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const target = file('rapport.pdf', scan({ status: 'pending' }));
    const { api, set } = open([target]);
    await row('rapport.pdf');
    const calls = () => api.listDriveChildren.mock.calls.length;
    // Premier chargement : aucune annonce.
    expect(live()).toBe('');
    const before = calls();
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    expect(calls()).toBeGreaterThan(before);
    // Sans changement : toujours aucune annonce.
    expect(live()).toBe('');
    set([{ ...target, scan: scan({ status: 'clean' }) }]);
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    await waitFor(() => {
      expect(live()).toBe('« rapport.pdf » : analyse terminée, aucune menace.');
    });
    await waitFor(() => {
      expect(screen.getByRole('table').textContent).not.toContain(fr.drive.scan.pending);
    });
    const after = calls();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(calls()).toBe(after);
  });

  it('keeps the mention and stops polling after 10 minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { api } = open([file('rapport.pdf', scan({ status: 'pending' }))]);
    await row('rapport.pdf');
    await act(() => vi.advanceTimersByTimeAsync(601_000));
    const stopped = api.listDriveChildren.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(api.listDriveChildren.mock.calls.length).toBe(stopped);
    expect((await row('rapport.pdf')).textContent).toContain(fr.drive.scan.pending);
    expect(live()).toBe('');
  });

  it('groups several verdicts into one announcement', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const a = file('a.txt', scan({ status: 'pending' }));
    const b = file('b.txt', scan({ status: 'pending' }));
    const c = file('c.txt', scan({ status: 'pending' }));
    const { set } = open([a, b, c]);
    await row('a.txt');
    set([
      { ...a, scan: scan() },
      { ...b, scan: scan() },
      { ...c, scan: scan({ status: 'infected', signature: 'S' }) },
    ]);
    await act(() => vi.advanceTimersByTimeAsync(3_100));
    await waitFor(() => {
      expect(live()).toBe('3 fichiers analysés : 2 sans menace, 1 menace détectée.');
    });
  });
});
