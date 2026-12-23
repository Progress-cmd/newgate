// Ce qui se passe quand deux actions se croisent, quand une lecture échoue, et où va le focus.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { type fakeDrive, live, openDrive, rowActions } from './fake-drive.ts';

const t = fr.drive;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const letters = ({ add, root }: ReturnType<typeof fakeDrive>) => {
  for (const letter of ['a', 'b', 'c']) add('file', root.nodeId, `${letter}.txt`, 100);
};
const box = (name: string) => screen.getByRole('checkbox', { name: `Sélectionner ${name}` });
const shown = (name: string) =>
  screen.queryByRole('rowheader', { name: new RegExp(name) }) !== null;
const bar = () => screen.getByRole('group', { name: fr.common.selection.toolbar });
const open = async (options: Parameters<typeof openDrive>[2] = {}, path = '/drive') => {
  const view = openDrive(path, false, { fill: letters, ...options });
  await screen.findByRole('table');
  return view;
};
const pause = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

/** Retient les appels d'une route jusqu'à `release()`. */
function hold(route: unknown) {
  const mock = vi.mocked(route as (...args: unknown[]) => Promise<unknown>);
  const usual = mock.getMockImplementation();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  mock.mockImplementation(async (...args) => {
    await gate;
    return usual?.(...args);
  });
  return () =>
    act(() => {
      release();
      return Promise.resolve();
    });
}

describe('files: nothing invisible is ever touched', () => {
  it('keeps the list on screen when reading it again fails', async () => {
    const { api, services } = await open();
    vi.mocked(api.listDriveChildren).mockRejectedValue(new ApiError(503, '/problems/unavailable'));
    await act(() => services.queryClient.invalidateQueries({ queryKey: ['drive', 'children'] }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(shown('a.txt')).toBe(true);
  });

  it('selects nothing behind the message of a search it did not run', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    const field = screen.getByRole('searchbox');
    await user.type(field, 'txt');
    await screen.findByRole('heading', { level: 1, name: /txt/ });
    await waitFor(() => {
      expect(shown('a.txt')).toBe(true);
    });
    await user.type(field, ' b c d e f g h i');
    await screen.findByText(/8 mots/);
    act(() => {
      field.blur();
    });
    await user.keyboard('{Control>}a{/Control}{Delete}');
    expect(api.trashDriveNode).not.toHaveBeenCalled();
  });
});

describe('files: one action at a time', () => {
  it('never undoes the previous action while another one runs', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}');
    await screen.findByRole('button', { name: fr.common.undo.action });
    const release = hold(api.trashDriveNode);
    await user.click(box('b.txt'));
    await user.keyboard('{Delete}');
    await user.keyboard('{Control>}z{/Control}');
    await release();
    await waitFor(() => {
      expect(shown('b.txt')).toBe(false);
    });
    expect(api.restoreDriveNode).not.toHaveBeenCalled();
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(shown('b.txt')).toBe(true);
    });
    expect(shown('a.txt')).toBe(false);
  });

  it('sends a repeated Delete once', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    const release = hold(api.trashDriveNode);
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}{Delete}');
    await waitFor(() => {
      expect(
        within(bar()).getByRole('button', { name: t.trash }).getAttribute('aria-disabled'),
      ).toBe('true');
    });
    await release();
    await waitFor(() => {
      expect(shown('a.txt')).toBe(false);
    });
    expect(api.trashDriveNode).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('forgets the undo with its message', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}');
    await user.click(await screen.findByRole('button', { name: fr.common.undo.close }));
    await user.keyboard('{Control>}z{/Control}');
    await pause(20);
    expect(api.restoreDriveNode).not.toHaveBeenCalled();
    expect(document.activeElement?.tagName).toBe('H1');
  });

  it('turns a star off after having turned it on, whatever the order of the answers', async () => {
    const user = userEvent.setup();
    const { api, nodes } = await open();
    const release = hold(api.setDriveFavorite);
    const star = () => screen.getByRole('button', { name: 'Favori : a.txt' });
    await user.click(star());
    await user.click(star());
    expect(api.setDriveFavorite).toHaveBeenCalledOnce();
    await release();
    await waitFor(() => {
      expect(vi.mocked(api.setDriveFavorite as never as () => void).mock.calls).toHaveLength(2);
    });
    await waitFor(() => {
      expect([...nodes.values()].some((n) => n.favorite)).toBe(false);
    });
  });

  it('cannot close the move dialog while the move is on its way', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.move }));
    const dialog = screen.getByRole('dialog');
    await user.click(await within(dialog).findByRole('button', { name: 'Ouvrir Photos' }));
    const go = await within(dialog).findByRole('button', { name: 'Déplacer dans « Photos »' });
    let refuse: (error: Error) => void = () => undefined;
    vi.mocked(api.updateDriveNode).mockReturnValue(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );
    await user.click(go);
    await user.click(within(dialog).getByRole('button', { name: fr.common.dialog.cancel }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    act(() => {
      refuse(new ApiError(409, '/problems/name-taken'));
    });
    expect((await within(dialog).findByRole('alert')).textContent).toContain(
      fr.problems['name-taken'],
    );
  });
});

describe('files: a folder and what it holds, selected together', () => {
  const nested = ({ add, root }: ReturnType<typeof fakeDrive>) => {
    const outer = add('folder', root.nodeId, 'Mes factures');
    const inner = add('folder', outer.nodeId, 'Factures 2026');
    add('file', inner.nodeId, 'facture mars.pdf', 10);
  };

  it('trashes the folder once, and puts everything back where it was', async () => {
    const user = userEvent.setup();
    const { api, nodes } = await open({ fill: nested });
    const parents = () => [...nodes.values()].map((n) => [n.name, n.parentId]);
    const before = parents();
    await user.type(screen.getByRole('searchbox'), 'facture');
    await waitFor(() => {
      expect(shown('facture mars.pdf')).toBe(true);
    });
    act(() => {
      screen.getByRole('searchbox').blur();
    });
    await user.keyboard('{Control>}a{/Control}{Delete}');
    await screen.findByRole('button', { name: fr.common.undo.action });
    expect(api.trashDriveNode).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(shown('facture mars.pdf')).toBe(true);
    });
    expect(parents()).toEqual(before);
  });

  it('restores a folder before what was trashed inside it earlier', async () => {
    const user = userEvent.setup();
    const { nodes } = await open(
      {
        fill: (drive) => {
          nested(drive);
          const at = (name: string, date: string) => {
            for (const n of drive.nodes.values()) if (n.name === name) n.trashedAt = date;
          };
          at('Factures 2026', '2026-12-01T09:00:00.000Z');
          at('Mes factures', '2026-12-02T09:00:00.000Z');
        },
      },
      '/drive/trash',
    );
    await user.keyboard('{Control>}a{/Control}');
    await user.click(within(bar()).getByRole('button', { name: t.trashPage.restore }));
    expect(await screen.findByText(t.trashPage.empty)).toBeTruthy();
    const named = (name: string) => [...nodes.values()].find((n) => n.name === name);
    expect(named('Factures 2026')?.parentId).toBe(named('Mes factures')?.nodeId);
  });

  it('says when an item could not go back to its folder', async () => {
    const user = userEvent.setup();
    const { nodes } = await open({ fill: nested });
    await user.type(screen.getByRole('searchbox'), 'facture mars');
    await waitFor(() => {
      expect(shown('facture mars.pdf')).toBe(true);
    });
    await user.click(box('facture mars.pdf'));
    await user.keyboard('{Delete}');
    await screen.findByRole('button', { name: fr.common.undo.action });
    for (const n of nodes.values()) if (n.name === 'Mes factures') n.trashedAt = n.createdAt;
    await user.click(screen.getByRole('button', { name: fr.common.undo.action }));
    expect(await screen.findAllByText(/1 élément remis dans Mes fichiers/)).not.toEqual([]);
  });
});

describe('files: focus and announcements', () => {
  it('keeps the focus on the favorite button of the bar', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('a.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.favorite.add }));
    const button = await within(bar()).findByRole('button', { name: t.favorite.remove });
    expect(document.activeElement).toBe(button);
  });

  it('goes back to the row when the selection is cleared from the bar', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('b.txt'));
    await user.click(within(bar()).getByRole('button', { name: fr.common.selection.clear }));
    expect(document.activeElement).toBe(box('b.txt'));
  });

  it('goes to the next row when a favorite leaves the favorites', async () => {
    const user = userEvent.setup();
    await open(
      {
        fill: (drive) => {
          letters(drive);
          for (const n of drive.nodes.values()) if (/^[ab]\.txt$/.test(n.name)) n.favorite = true;
        },
      },
      '/drive/favorites',
    );
    await user.click(screen.getByRole('button', { name: 'Favori : a.txt' }));
    await waitFor(() => {
      expect(shown('a.txt')).toBe(false);
    });
    const next = await rowActions('b.txt');
    await waitFor(() => {
      expect(document.activeElement).toBe(next);
    });
  });

  it('leaves the focus to someone who is typing', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    const release = hold(api.trashDriveNode);
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}');
    const field = screen.getByRole('searchbox');
    await user.click(field);
    await release();
    await waitFor(() => {
      expect(shown('a.txt')).toBe(false);
    });
    await pause(50);
    expect(document.activeElement).toBe(field);
  });

  it('says the number of results once, not at every reading', async () => {
    const user = userEvent.setup();
    const { api, services } = await open();
    await user.type(screen.getByRole('searchbox'), 'txt');
    await waitFor(() => {
      expect(live()).toBe('4 résultats');
    });
    await user.click(box('a.txt'));
    await waitFor(() => {
      expect(live()).toBe('1 sélectionné');
    });
    const release = hold(api.searchDrive);
    void services.queryClient.invalidateQueries({ queryKey: ['drive', 'search'] });
    await pause(50);
    await release();
    await pause(150);
    expect(live()).toBe('1 sélectionné');
  });
});
