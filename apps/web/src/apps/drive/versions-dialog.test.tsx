import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiClient, type DriveNode, type DriveVersion } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';

const ROOT = '0193a000-0000-7000-8000-000000000001';
const FILE = '0193a000-0000-7000-8000-000000000002';
const OLD = '0193a000-0000-7000-8000-000000000003';
const ALICE = '0193a000-0000-7000-8000-00000000000a';
const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T09:00:00.000Z`;
const CLEAN = {
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
} as const;

const node = (id: string, kind: DriveNode['kind'], name: string): DriveNode => ({
  nodeId: id,
  kind,
  parentId: kind === 'root' ? null : ROOT,
  name,
  sizeBytes: kind === 'file' ? 3000 : 0,
  createdAt: at(1),
  updatedAt: at(8),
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
});

const version = (versionId: string | null, day: number, sizeBytes: number): DriveVersion => ({
  versionId,
  sizeBytes,
  authorId: ALICE,
  authorName: 'Alice Martin',
  scan: CLEAN,
  at: at(day),
});

async function openVersions(overrides: Partial<ApiClient> = {}) {
  let list = [version(null, 8, 3000), version(OLD, 2, 2000)];
  const api = {
    getDriveRoot: vi.fn(() => Promise.resolve(node(ROOT, 'root', ''))),
    getDriveNode: vi.fn(() => Promise.resolve({ ...node(ROOT, 'root', ''), path: [] })),
    listDriveChildren: vi.fn(() =>
      Promise.resolve({ items: [node(FILE, 'file', 'rapport.docx')], next: null }),
    ),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 5000,
        reservedBytes: 0,
        limitBytes: 1e9,
        maxFileBytes: 1e9,
        officeEnabled: false,
        previewEnabled: false,
      }),
    ),
    listDriveVersions: vi.fn(() => Promise.resolve(list)),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: at(9) }),
    ),
    restoreDriveVersion: vi.fn(() => {
      list = [version(null, 9, 2000), version('v2', 8, 3000), version(OLD, 2, 2000)];
      return Promise.resolve(node(FILE, 'file', 'rapport.docx'));
    }),
    ...overrides,
  } satisfies Partial<ApiClient>;
  const user = userEvent.setup();
  renderApp({ path: '/drive', api });
  await user.click(await screen.findByRole('button', { name: 'Actions pour rapport.docx' }));
  await user.click(screen.getByRole('menuitem', { name: fr.drive.versions.open }));
  const dialog = await screen.findByRole('dialog', { name: 'Versions de « rapport.docx »' });
  return { api, user, dialog };
}

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

describe('versions dialog', () => {
  it('lists the current version first, with date, author and size', async () => {
    const { dialog } = await openVersions();
    const items = await within(dialog).findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain(fr.drive.versions.current);
    expect(items[1]?.textContent).not.toContain(fr.drive.versions.current);
    expect(items[1]?.textContent).toMatch(/2 déc\. 2026.*Alice Martin.*2\s?ko/);
    expect(await axeViolations()).toEqual([]);
  });

  it('offers no restore on the current version', async () => {
    const { dialog } = await openVersions();
    const [current, old] = await within(dialog).findAllByRole('listitem');
    if (current === undefined || old === undefined) throw new Error('versions attendues');
    expect(within(current).queryByRole('button', { name: /^Restaurer/ })).toBeNull();
    expect(within(current).getByRole('button', { name: /^Télécharger/ })).toBeTruthy();
    expect(within(old).getByRole('button', { name: /^Restaurer/ })).toBeTruthy();
  });

  it('downloads the chosen version', async () => {
    const { dialog, user, api } = await openVersions();
    const buttons = await within(dialog).findAllByRole('button', { name: /^Télécharger/ });
    await user.click(buttons[1] ?? document.body);
    expect(api.issueDriveDownload).toHaveBeenLastCalledWith(FILE, OLD);
    await user.click(buttons[0] ?? document.body);
    expect(api.issueDriveDownload).toHaveBeenLastCalledWith(FILE, undefined);
  });

  it('asks before restoring, then shows the new list', async () => {
    const { dialog, user, api } = await openVersions();
    await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
    expect(within(dialog).getByText(fr.drive.versions.confirmText)).toBeTruthy();
    const cancel = within(dialog).getByRole('button', { name: fr.common.dialog.cancel });
    await waitFor(() => {
      expect(document.activeElement).toBe(cancel);
    });
    expect(api.restoreDriveVersion).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
    expect(api.restoreDriveVersion).toHaveBeenCalledWith(FILE, OLD);
    await waitFor(() => {
      expect(within(dialog).getAllByRole('listitem')).toHaveLength(3);
    });
    await waitFor(() => {
      expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
        'Version restaurée. Le contenu précédent reste dans les versions.',
      );
    });
  });

  it('cannot be cancelled once the restore has started', async () => {
    let finish: (node: DriveNode) => void = () => undefined;
    const { dialog, user } = await openVersions({
      restoreDriveVersion: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
    await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
    const cancel = within(dialog).getByRole('button', { name: fr.common.dialog.cancel });
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    await user.click(cancel);
    expect(within(dialog).getByText(fr.drive.versions.confirmText)).toBeTruthy();
    finish(node(FILE, 'file', 'rapport.docx'));
    expect(await within(dialog).findAllByRole('listitem')).toHaveLength(2);
  });

  it('tells apart two versions of the same minute', async () => {
    const close = version('v9', 2, 2000);
    const { dialog } = await openVersions({
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 1),
          { ...close, at: '2026-12-02T09:00:41.000Z' },
          version(OLD, 2, 1),
        ]),
    });
    const buttons = await within(dialog).findAllByRole('button', { name: /^Restaurer/ });
    const names = buttons.map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
  });

  it('explains that an open file must be closed first, once the editor had time to let go', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const restoreDriveVersion = vi.fn(() =>
        Promise.reject(new ApiError(409, '/problems/file-in-use')),
      );
      const { dialog, user } = await openVersions({ restoreDriveVersion });
      await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
      await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
      expect(await within(dialog).findByText(fr.drive.versions.waitingEditor)).toBeTruthy();
      expect(within(dialog).queryByRole('alert')).toBeNull();
      await vi.advanceTimersByTimeAsync(16_000);
      expect((await within(dialog).findByRole('alert')).textContent).toBe(
        fr.problems['file-in-use'],
      );
      // Un essai par seconde pendant 15 s, pas davantage.
      expect(restoreDriveVersion.mock.calls.length).toBeGreaterThan(10);
      expect(restoreDriveVersion.mock.calls.length).toBeLessThanOrEqual(16);
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores on its own once the editor has finished saving', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let refusals = 2;
      const restoreDriveVersion = vi.fn(() =>
        refusals-- > 0
          ? Promise.reject(new ApiError(409, '/problems/file-in-use'))
          : Promise.resolve(node(FILE, 'file', 'rapport.docx')),
      );
      const { dialog, user } = await openVersions({ restoreDriveVersion });
      await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
      await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
      await vi.advanceTimersByTimeAsync(3_000);
      await waitFor(() => {
        expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe(
          fr.drive.versions.restored,
        );
      });
      expect(restoreDriveVersion).toHaveBeenCalledTimes(3);
      expect(within(dialog).queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops trying when the dialog is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const restoreDriveVersion = vi.fn(() =>
        Promise.reject(new ApiError(409, '/problems/file-in-use')),
      );
      const { dialog, user } = await openVersions({ restoreDriveVersion });
      await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
      await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
      await within(dialog).findByText(fr.drive.versions.waitingEditor);
      // Échap ferme le <dialog> natif : jsdom ne le fait pas, on envoie l'évènement du navigateur.
      fireEvent(dialog, new Event('close'));
      await waitFor(() => {
        expect(dialog.isConnected).toBe(false);
      });
      const calls = restoreDriveVersion.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(restoreDriveVersion.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not wait on other refusals', async () => {
    const restoreDriveVersion = vi.fn(() =>
      Promise.reject(new ApiError(404, '/problems/not-found')),
    );
    const { dialog, user } = await openVersions({ restoreDriveVersion });
    await user.click(await within(dialog).findByRole('button', { name: /^Restaurer/ }));
    await user.click(within(dialog).getByRole('button', { name: fr.drive.versions.restore }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe(fr.problems['not-found']);
    expect(restoreDriveVersion).toHaveBeenCalledTimes(1);
  });

  it('reads the list again after a refused download: the version may be gone', async () => {
    const { dialog, user, api } = await openVersions({
      issueDriveDownload: vi.fn(() => Promise.reject(new ApiError(404, '/problems/not-found'))),
    });
    const buttons = await within(dialog).findAllByRole('button', { name: /^Télécharger/ });
    const before = vi.mocked(api.listDriveVersions).mock.calls.length;
    await user.click(buttons[1] ?? document.body);
    expect(await within(dialog).findByText(fr.problems['not-found'])).toBeTruthy();
    await waitFor(() => {
      expect(vi.mocked(api.listDriveVersions).mock.calls.length).toBe(before + 1);
    });
  });
});

describe('versions dialog: scan statuses', () => {
  const withScan = (v: DriveVersion, scan: Partial<DriveVersion['scan']>): DriveVersion => ({
    ...v,
    scan: { ...v.scan, ...scan },
  });
  const itemOf = async (dialog: HTMLElement, index: number) => {
    const items = await within(dialog).findAllByRole('listitem');
    const item = items[index];
    if (item === undefined) throw new Error('version attendue');
    return item;
  };

  it('shows each version with its own status, as text', async () => {
    const { dialog } = await openVersions({
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), { status: 'infected', signature: 'Win.Test.X' }),
        ]),
    });
    expect((await itemOf(dialog, 0)).textContent).not.toContain('Menace');
    expect((await itemOf(dialog, 1)).textContent).toContain('Menace détectée : Win.Test.X');
    expect(await axeViolations()).toEqual([]);
  });

  it('refuses to restore or download an infected version, saying why, and does not call the API', async () => {
    const { dialog, user, api } = await openVersions({
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), { status: 'infected', signature: 'S' }),
        ]),
    });
    const item = await itemOf(dialog, 1);
    const restore = within(item).getByRole('button', { name: /^Restaurer/ });
    const download = within(item).getByRole('button', { name: /^Télécharger/ });
    for (const [button, reason] of [
      [restore, fr.drive.scan.reason.versionInfected],
      [download, fr.drive.scan.reason.infected],
    ] as const) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      expect(
        document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent,
      ).toBe(reason);
      await user.click(button);
    }
    expect(within(dialog).queryByText(fr.drive.versions.confirmText)).toBeNull();
    expect(api.issueDriveDownload).not.toHaveBeenCalled();
    expect(
      within(item).queryByRole('button', { name: new RegExp(fr.drive.scan.release) }),
    ).toBeNull();
  });

  it('a pending version of someone else cannot be restored', async () => {
    const { dialog } = await openVersions({
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), { status: 'pending', mine: false }),
        ]),
    });
    const restore = within(await itemOf(dialog, 1)).getByRole('button', { name: /^Restaurer/ });
    expect(restore.getAttribute('aria-disabled')).toBe('true');
    expect(
      document.getElementById(restore.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(fr.drive.scan.reason.versionPending);
  });

  it('releases an unscannable version for its depositor, with the version date in the dialog', async () => {
    const releaseDriveContent = vi.fn(() => Promise.resolve(node(FILE, 'file', 'rapport.docx')));
    const { dialog, user } = await openVersions({
      releaseDriveContent,
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), { status: 'unscannable', reason: 'encrypted' }),
        ]),
    });
    const item = await itemOf(dialog, 1);
    const restore = within(item).getByRole('button', { name: /^Restaurer/ });
    expect(
      document.getElementById(restore.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(fr.drive.scan.reason.versionReleaseFirst);
    await user.click(within(item).getByRole('button', { name: new RegExp(fr.drive.scan.release) }));
    const release = await screen.findByRole('dialog', {
      name: /^Libérer la version du 2 déc\. 2026/,
    });
    await user.click(
      within(release).getByRole('button', { name: fr.drive.scan.releaseDialog.confirm }),
    );
    await waitFor(() => {
      expect(releaseDriveContent).toHaveBeenCalledWith(FILE, OLD);
    });
  });

  it('offers no release to someone who did not deposit the version', async () => {
    const { dialog } = await openVersions({
      listDriveVersions: () =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), {
            status: 'unscannable',
            reason: 'encrypted',
            mine: false,
          }),
        ]),
    });
    expect(
      within(await itemOf(dialog, 1)).queryByRole('button', {
        name: new RegExp(fr.drive.scan.release),
      }),
    ).toBeNull();
  });

  it('reads the list again while a version is pending, announces the verdict, and stops with the dialog', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let verdict: DriveVersion['scan']['status'] = 'pending';
      const listDriveVersions = vi.fn(() =>
        Promise.resolve([
          version(null, 8, 3000),
          withScan(version(OLD, 2, 2000), { status: verdict }),
        ]),
      );
      const { dialog } = await openVersions({ listDriveVersions });
      await itemOf(dialog, 1);
      const before = listDriveVersions.mock.calls.length;
      await vi.advanceTimersByTimeAsync(3_100);
      expect(listDriveVersions.mock.calls.length).toBeGreaterThan(before);
      expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('');
      verdict = 'clean';
      await vi.advanceTimersByTimeAsync(3_100);
      await waitFor(() => {
        expect(document.querySelector('[aria-live="polite"]')?.textContent).toMatch(
          /analyse terminée, aucune menace\./,
        );
      });
      const calls = listDriveVersions.mock.calls.length;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(listDriveVersions.mock.calls.length).toBe(calls);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('infected version released by the administration', () => {
    const released = () =>
      Promise.resolve([
        version(null, 8, 3000),
        withScan(version(OLD, 2, 2000), {
          status: 'infected',
          signature: 'Win.Test.X',
          released: true,
        }),
      ]);

    it('asks a warning before issuing the download, and does nothing when cancelled', async () => {
      const { dialog, user, api } = await openVersions({ listDriveVersions: released });
      const item = await itemOf(dialog, 1);
      await user.click(within(item).getByRole('button', { name: /^Télécharger/ }));
      const warn = await screen.findByRole('dialog', { name: fr.drive.scan.warnDialog.title });
      expect(api.issueDriveDownload).not.toHaveBeenCalled();
      const cancel = within(warn).getByRole('button', { name: fr.common.dialog.cancel });
      await waitFor(() => {
        expect(document.activeElement).toBe(cancel);
      });
      await user.click(cancel);
      expect(api.issueDriveDownload).not.toHaveBeenCalled();
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: fr.drive.scan.warnDialog.title })).toBeNull();
      });
      expect(
        within(await itemOf(dialog, 1)).getByRole('button', { name: /^Télécharger/ }),
      ).toBeTruthy();
    });

    it('downloads the chosen version once confirmed', async () => {
      const { dialog, user, api } = await openVersions({ listDriveVersions: released });
      await user.click(
        within(await itemOf(dialog, 1)).getByRole('button', { name: /^Télécharger/ }),
      );
      const warn = await screen.findByRole('dialog', { name: fr.drive.scan.warnDialog.title });
      await user.click(
        within(warn).getByRole('button', { name: fr.drive.scan.warnDialog.confirm }),
      );
      await waitFor(() => {
        expect(api.issueDriveDownload).toHaveBeenCalledWith(FILE, OLD);
      });
    });
  });
});
