import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DriveVersion } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations } from '../../test-support.tsx';
import { type fakeDrive, live, openDrive, rowActions } from './fake-drive.ts';

const t = fr.drive;
const CLEAN = {
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
} as const;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
afterEach(() => {
  vi.restoreAllMocks();
});

/** Fenêtre assez large pour garder le panneau à côté de la liste. */
function wide() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      Object.assign(new EventTarget(), {
        matches: media.includes('73.75rem'),
        media,
      }) as unknown as MediaQueryList,
  );
}
const versions = (): DriveVersion[] => [
  {
    versionId: null,
    sizeBytes: 300,
    authorId: 'u',
    authorName: 'Alice',
    at: '2026-12-08T09:00:00.000Z',
    scan: CLEAN,
  },
  {
    versionId: 'v1',
    sizeBytes: 200,
    authorId: 'u',
    authorName: 'Alice',
    at: '2026-12-01T09:00:00.000Z',
    scan: CLEAN,
  },
];
const fill = ({ api, add, root }: ReturnType<typeof fakeDrive>) => {
  api.listDriveVersions = vi.fn(() => Promise.resolve(versions()));
  api.restoreDriveVersion = vi.fn(() => Promise.resolve(add('file', root.nodeId, 'inutile.txt')));
  add('file', root.nodeId, 'plan.png', 4_200_000, { scan: CLEAN });
};
const panel = () => screen.getByRole('complementary', { name: t.details.title });
const box = (name: string) => screen.getByRole('checkbox', { name: `Sélectionner ${name}` });

describe('files: details panel', () => {
  it('says what a file is, where it is, and what the antivirus found', async () => {
    wide();
    const user = userEvent.setup();
    openDrive('/drive', false, { fill });
    await screen.findByRole('table');
    expect(within(panel()).getByText(t.details.none)).toBeTruthy();
    await user.click(box('plan.png'));
    const details = within(panel());
    expect(details.getByRole('heading', { name: 'plan.png' })).toBeTruthy();
    const value = (term: string) => details.getByText(term).nextElementSibling?.textContent;
    expect(value(t.details.type)).toBe(t.type.image);
    expect(value(t.details.size)).toMatch(/^4,2\s?Mo$/);
    expect(value(t.details.modified)).toMatch(/2026/);
    expect(value(t.details.location)).toBe('Mes fichiers');
    expect(value(t.details.scan)).toBe(t.details.clean);
    expect(await axeViolations()).toEqual([]);
  });

  it('explains a doubtful name and the macros of a document (D-125)', async () => {
    wide();
    const user = userEvent.setup();
    const name = 'budget   2026.xlsm';
    openDrive('/drive', false, {
      fill: ({ api, add, root }) => {
        api.listDriveVersions = vi.fn(() => Promise.resolve(versions()));
        add('file', root.nodeId, name, 10, { scan: CLEAN, macros: true });
      },
    });
    await screen.findByRole('table');
    await user.click(screen.getByRole('checkbox', { name: /budget/ }));
    const details = within(panel());
    expect(details.getByText(t.nameDoubt.spaces)).toBeTruthy();
    expect(details.getByText(t.scan.macrosAdvice)).toBeTruthy();
    expect(details.getByText(t.details.clean)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('lists the versions and restores one', async () => {
    wide();
    const user = userEvent.setup();
    const { api } = openDrive('/drive', false, { fill });
    await screen.findByRole('table');
    await user.click(box('plan.png'));
    await user.click(
      await within(panel()).findByRole('button', { name: /^Restaurer la version du/ }),
    );
    expect(within(panel()).getByText(t.versions.confirmText)).toBeTruthy();
    await user.click(within(panel()).getByRole('button', { name: t.versions.restore }));
    await waitFor(() => {
      expect(api.restoreDriveVersion).toHaveBeenCalledOnce();
    });
    await waitFor(() => {
      expect(live()).toBe(t.versions.restored);
    });
  });

  it('adds up several items', async () => {
    wide();
    const user = userEvent.setup();
    openDrive('/drive', false, { fill });
    await screen.findByRole('table');
    await user.click(box('plan.png'));
    await user.click(box('notes.txt'));
    expect(within(panel()).getByText('2 éléments')).toBeTruthy();
    expect(within(panel()).getByText(/^Taille des fichiers : 4,2\s?Mo$/)).toBeTruthy();
  });

  it('is closed for good with its button, on this device', async () => {
    wide();
    const user = userEvent.setup();
    const { services } = openDrive('/drive', false, { fill });
    await screen.findByRole('table');
    await user.click(within(panel()).getByRole('button', { name: t.details.close }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(services.preferences.get('drive.panel')).toBe('closed');
    const toggle = screen.getByRole('button', { name: t.details.toggle });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
  });

  it('covers a narrow page only on demand, and gives the focus back', async () => {
    const user = userEvent.setup();
    openDrive('/drive', false, { fill });
    await screen.findByRole('table');
    expect(screen.queryByRole('complementary')).toBeNull();
    const actions = await rowActions('plan.png');
    await user.click(actions);
    await user.click(screen.getByRole('menuitem', { name: t.details.open }));
    expect(within(panel()).getByRole('heading', { name: 'plan.png' })).toBeTruthy();
    await waitFor(() => {
      expect(panel().contains(document.activeElement)).toBe(true);
    });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.activeElement).toBe(actions);
  });
});
