// Sélection, actions groupées, annulation, glisser-déposer, clic droit (D-102).
import { act, createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations } from '../../test-support.tsx';
import { type fakeDrive, live, openDrive, rowActions } from './fake-drive.ts';

const t = fr.drive;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const letters = ({ add, root }: ReturnType<typeof fakeDrive>) => {
  for (const letter of ['a', 'b', 'c', 'd', 'e']) add('file', root.nodeId, `${letter}.txt`, 100);
};
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>('checkbox', { name: `Sélectionner ${name}` });
const chosen = () =>
  screen
    .getAllByRole<HTMLInputElement>('checkbox', { name: /^Sélectionner / })
    .filter((b) => b.checked)
    .map((b) => (b.getAttribute('aria-label') ?? '').replace('Sélectionner ', ''));
const row = (name: string) => box(name).closest('tr') as HTMLElement;
const shown = (name: string) =>
  screen.queryByRole('rowheader', { name: new RegExp(name) }) !== null;
const bar = () => screen.getByRole('group', { name: fr.common.selection.toolbar });
const open = async (options: Parameters<typeof openDrive>[2] = {}) => {
  const view = openDrive('/drive', false, { fill: letters, ...options });
  await screen.findByRole('table');
  return view;
};
const undo = (user: UserEvent) =>
  user.click(screen.getByRole('button', { name: fr.common.undo.action }));

describe('files: selection', () => {
  it('selects with the checkboxes alone, says how many, and clears', async () => {
    const user = userEvent.setup();
    await open();
    box('a.txt').focus();
    await user.keyboard(' ');
    await user.click(box('c.txt'));
    expect(chosen()).toEqual(['a.txt', 'c.txt']);
    expect(within(bar()).getByText('2 sélectionnés')).toBeTruthy();
    await waitFor(() => {
      expect(live()).toBe('2 sélectionnés');
    });
    expect(await axeViolations()).toEqual([]);
    await user.click(within(bar()).getByRole('button', { name: fr.common.selection.clear }));
    expect(chosen()).toEqual([]);
    expect(screen.queryByRole('group', { name: fr.common.selection.toolbar })).toBeNull();
  });

  it('selects a row, adds with Ctrl, extends with Shift in the order shown', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(row('a.txt'));
    expect(chosen()).toEqual(['a.txt']);
    await user.keyboard('{Control>}');
    await user.click(row('c.txt'));
    await user.keyboard('{/Control}');
    expect(chosen()).toEqual(['a.txt', 'c.txt']);
    await user.keyboard('{Shift>}');
    await user.click(row('e.txt'));
    await user.keyboard('{/Shift}');
    expect(chosen()).toEqual(['c.txt', 'd.txt', 'e.txt']);
    await user.click(row('b.txt'));
    expect(chosen()).toEqual(['b.txt']);
  });

  it('extends from the checkboxes too', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('b.txt'));
    await user.keyboard('{Shift>}');
    await user.click(box('d.txt'));
    await user.keyboard('{/Shift}');
    expect(chosen()).toEqual(['b.txt', 'c.txt', 'd.txt']);
  });

  it('takes everything with Ctrl+A, nothing with Escape', async () => {
    const user = userEvent.setup();
    await open();
    await user.keyboard('{Control>}a{/Control}');
    expect(chosen()).toHaveLength(8);
    const all = screen.getByRole<HTMLInputElement>('checkbox', { name: t.selection.all });
    expect(all.checked).toBe(true);
    await user.keyboard('{Escape}');
    expect(chosen()).toEqual([]);
    await user.click(box('a.txt'));
    expect(all.indeterminate).toBe(true);
    await user.click(all);
    expect(chosen()).toHaveLength(8);
    await user.click(all);
    expect(chosen()).toEqual([]);
  });

  it('leaves Ctrl+A to a text field', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('searchbox'));
    await user.keyboard('{Control>}a{/Control}');
    expect(chosen()).toEqual([]);
  });

  it('forgets the selection in another folder', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('a.txt'));
    await user.click(screen.getByRole('link', { name: 'Photos' }));
    await screen.findByRole('heading', { level: 1, name: 'Photos' });
    expect(screen.queryByRole('group', { name: fr.common.selection.toolbar })).toBeNull();
  });

  it('opens at the touch of a finger, where the box selects', async () => {
    const user = userEvent.setup();
    await open();
    await user.pointer({ keys: '[TouchA]', target: box('a.txt') });
    expect(chosen()).toEqual(['a.txt']);
    await user.pointer({ keys: '[TouchA]', target: row('Photos') });
    expect(await screen.findByRole('heading', { level: 1, name: 'Photos' })).toBeTruthy();
  });
});

describe('files: actions on several items, and undo', () => {
  it('trashes the selection and brings it back with the button', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    await user.click(box('c.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.trash }));
    await waitFor(() => {
      expect(shown('a.txt') || shown('c.txt')).toBe(false);
    });
    await waitFor(() => {
      expect(live()).toBe('2 éléments mis à la corbeille. Ctrl+Z pour annuler.');
    });
    await undo(user);
    await waitFor(() => {
      expect(shown('a.txt') && shown('c.txt')).toBe(true);
    });
    expect(api.restoreDriveNode).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(live()).toBe(fr.common.undo.done);
    });
    expect(screen.queryByRole('button', { name: fr.common.undo.action })).toBeNull();
  });

  it('undoes only what succeeded, and says what did not', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    const trash = vi.mocked(api.trashDriveNode);
    const usual = trash.getMockImplementation();
    let calls = 0;
    trash.mockImplementation((id) => {
      calls += 1;
      return calls === 2
        ? Promise.reject(new ApiError(409, '/problems/file-in-use'))
        : (usual?.(id) ?? Promise.resolve());
    });
    for (const name of ['a.txt', 'b.txt', 'c.txt']) await user.click(box(name));
    await user.keyboard('{Delete}');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain("1 élément n'a pas pu être traité (b.txt).");
    expect(alert.textContent).toContain(fr.problems['file-in-use']);
    expect(shown('b.txt')).toBe(true);
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(shown('a.txt') && shown('c.txt')).toBe(true);
    });
    expect(api.restoreDriveNode).toHaveBeenCalledTimes(2);
  });

  it('moves the selection with the dialog, and back', async () => {
    const user = userEvent.setup();
    const { nodes, root, photos } = await open();
    await user.click(box('a.txt'));
    await user.click(box('b.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.move }));
    const dialog = screen.getByRole('dialog', { name: 'Déplacer 2 éléments' });
    await user.click(await within(dialog).findByRole('button', { name: 'Ouvrir Photos' }));
    await user.click(
      await within(dialog).findByRole('button', { name: 'Déplacer dans « Photos »' }),
    );
    const inside = (id: string) =>
      [...nodes.values()].filter((n) => n.parentId === id && /^[ab]\.txt$/.test(n.name)).length;
    await waitFor(() => {
      expect(inside(photos.nodeId)).toBe(2);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await undo(user);
    await waitFor(() => {
      expect(inside(root.nodeId)).toBe(2);
    });
  });

  it('never offers to move a folder into itself', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('Photos'));
    await user.click(box('a.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.move }));
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText(t.dialog.noFolders)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Ouvrir Photos' })).toBeNull();
  });

  it('renames with F2, and takes the old name back', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('a.txt'));
    await user.keyboard('{F2}');
    const input = await screen.findByRole('textbox', { name: fr.common.dialog.name });
    await user.clear(input);
    await user.type(input, 'z.txt{Enter}');
    await waitFor(() => {
      expect(shown('z.txt')).toBe(true);
    });
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(shown('a.txt')).toBe(true);
    });
    expect(shown('z.txt')).toBe(false);
  });

  it('overwrites nothing when the old name was taken meanwhile', async () => {
    const user = userEvent.setup();
    const { add, root } = await open();
    await user.click(await rowActions('a.txt'));
    await user.click(screen.getByRole('menuitem', { name: t.rename }));
    const input = await screen.findByRole('textbox', { name: fr.common.dialog.name });
    await user.clear(input);
    await user.type(input, 'z.txt{Enter}');
    await waitFor(() => {
      expect(shown('z.txt')).toBe(true);
    });
    add('file', root.nodeId, 'a.txt', 1);
    await undo(user);
    expect((await screen.findByRole('alert')).textContent).toContain(fr.problems['name-taken']);
    await waitFor(() => {
      expect(shown('a.txt') && shown('z.txt')).toBe(true);
    });
  });

  it('says when an item comes back under another name', async () => {
    const user = userEvent.setup();
    const { api, nodes } = await open();
    vi.mocked(api.restoreDriveNode).mockImplementation((id) => {
      const n = nodes.get(id);
      if (n === undefined) throw new Error('absent');
      Object.assign(n, { trashedAt: null, name: 'a (2).txt' });
      return Promise.resolve({ ...n });
    });
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}');
    await waitFor(() => {
      expect(shown('a.txt')).toBe(false);
    });
    await undo(user);
    expect(await screen.findAllByText(/1 élément remis sous un autre nom/)).not.toEqual([]);
  });

  it('keeps the undo while the user walks to another folder', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    await user.keyboard('{Delete}');
    await screen.findByRole('button', { name: fr.common.undo.action });
    await user.click(screen.getByRole('link', { name: 'Photos' }));
    await screen.findByRole('heading', { level: 1, name: 'Photos' });
    await undo(user);
    await waitFor(() => {
      expect(api.restoreDriveNode).toHaveBeenCalledOnce();
    });
  });

  it('adds several favorites at once', async () => {
    const user = userEvent.setup();
    const { nodes } = await open();
    await user.click(box('a.txt'));
    await user.click(box('b.txt'));
    await user.click(within(bar()).getByRole('button', { name: t.favorite.add }));
    await waitFor(() => {
      expect([...nodes.values()].filter((n) => n.favorite)).toHaveLength(2);
    });
    expect(await within(bar()).findByRole('button', { name: t.favorite.remove })).toBeTruthy();
  });

  it('restores several items from the trash', async () => {
    const user = userEvent.setup();
    openDrive('/drive/trash', false, {
      fill: (drive) => {
        letters(drive);
        for (const n of drive.nodes.values()) if (n.name < 'd') n.trashedAt = n.createdAt;
        drive.root.trashedAt = null;
      },
    });
    await screen.findByRole('table');
    await user.keyboard('{Control>}a{/Control}');
    await user.click(within(bar()).getByRole('button', { name: t.trashPage.restore }));
    await waitFor(() => {
      expect(live()).toMatch(/^\d éléments restaurés\.$/);
    });
    expect(await screen.findByText(t.trashPage.empty)).toBeTruthy();
  });
});

/** DataTransfer minimal, partagé par les événements d'un même glissement. */
function transfer(files: File[] = []) {
  const data = new Map<string, string>();
  return {
    get types() {
      return [...data.keys(), ...(files.length > 0 ? ['Files'] : [])];
    },
    files,
    items: files.map((file) => ({
      kind: 'file',
      getAsFile: () => file,
      webkitGetAsEntry: () => ({
        isFile: true,
        isDirectory: false,
        name: file.name,
        file: (ok: (found: File) => void) => {
          ok(file);
        },
      }),
    })),
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? '',
    clearData: () => {
      data.clear();
    },
    setDragImage: () => undefined,
    dropEffect: 'none',
    effectAllowed: 'all',
  };
}

function drag(from: HTMLElement, to: HTMLElement, dataTransfer = transfer()) {
  fireEvent.dragStart(from, { dataTransfer });
  fireEvent.dragEnter(to, { dataTransfer });
  const over = createEvent.dragOver(to, { dataTransfer });
  fireEvent(to, over);
  const accepted = over.defaultPrevented;
  const zone = screen.queryByText(/^Déposez pour téléverser/) !== null;
  if (accepted) fireEvent.drop(to, { dataTransfer });
  fireEvent.dragEnd(from, { dataTransfer });
  return { accepted, zone };
}

describe('files: drag and drop', () => {
  it('drops the selection on a folder, without opening the upload zone', async () => {
    const user = userEvent.setup();
    const { api, photos } = await open();
    await user.click(box('a.txt'));
    await user.click(box('b.txt'));
    expect(drag(row('b.txt'), row('Photos'))).toEqual({ accepted: true, zone: false });
    await waitFor(() => {
      expect(shown('a.txt') || shown('b.txt')).toBe(false);
    });
    expect(vi.mocked(api.updateDriveNode).mock.calls.map((c) => c[1])).toEqual([
      { parentId: photos.nodeId },
      { parentId: photos.nodeId },
    ]);
    expect(await screen.findByRole('button', { name: fr.common.undo.action })).toBeTruthy();
  });

  it('drags only the row grabbed when it is outside the selection', async () => {
    const user = userEvent.setup();
    const { api } = await open();
    await user.click(box('a.txt'));
    drag(row('c.txt'), row('Photos'));
    await waitFor(() => {
      expect(shown('c.txt')).toBe(false);
    });
    expect(shown('a.txt')).toBe(true);
    expect(api.updateDriveNode).toHaveBeenCalledOnce();
  });

  it('refuses a folder on itself and a file on a file', async () => {
    await open();
    expect(drag(row('Photos'), row('Photos')).accepted).toBe(false);
    expect(drag(row('a.txt'), row('b.txt')).accepted).toBe(false);
  });

  it('drops on the breadcrumb, never on where it already is', async () => {
    const user = userEvent.setup();
    const { nodes, root } = await open({
      fill: ({ add, photos }) => add('file', photos.nodeId, 'mer.png', 5),
    });
    await user.click(screen.getByRole('link', { name: 'Photos' }));
    await screen.findByRole('rowheader', { name: /mer\.png/ });
    const crumb = within(screen.getByRole('navigation', { name: t.breadcrumb })).getByRole('link', {
      name: t.root,
    });
    expect(drag(row('mer.png'), crumb).accepted).toBe(true);
    await waitFor(() => {
      expect([...nodes.values()].find((n) => n.name === 'mer.png')?.parentId).toBe(root.nodeId);
    });
  });

  it('refuses a folder on its own content, among search results', async () => {
    const user = userEvent.setup();
    await open({
      fill: ({ add, photos }) => add('folder', photos.nodeId, 'Photos de mer'),
    });
    await user.type(screen.getByRole('searchbox'), 'photos');
    await screen.findByRole('rowheader', { name: /Photos de mer/ });
    expect(drag(row('Photos'), row('Photos de mer')).accepted).toBe(false);
    // Déjà dedans : rien à faire.
    expect(drag(row('Photos de mer'), row('Photos')).accepted).toBe(false);
  });

  it('sends files of the computer into the folder they are dropped on', async () => {
    const { api, photos } = await open();
    const files = transfer([new File(['x'], 'mer.png')]);
    fireEvent.dragEnter(row('Photos'), { dataTransfer: files });
    fireEvent.dragOver(row('Photos'), { dataTransfer: files });
    expect(screen.getByText('Déposez pour téléverser dans « Photos »')).toBeTruthy();
    fireEvent.drop(row('Photos'), { dataTransfer: files });
    await waitFor(() => {
      expect(vi.mocked(api.startDriveUpload).mock.calls[0]?.[0]).toMatchObject({
        parentId: photos.nodeId,
        name: 'mer.png',
      });
    });
  });
});

describe('files: right click', () => {
  it('selects the item alone, then offers its actions', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('a.txt'));
    await user.pointer({ keys: '[MouseRight]', target: row('c.txt') });
    expect(chosen()).toEqual(['c.txt']);
    const menu = screen.getByRole('menu', { name: 'Actions pour c.txt' });
    expect(within(menu).getByRole('menuitem', { name: t.rename })).toBeTruthy();
  });

  it('keeps a selection it is part of', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(box('a.txt'));
    await user.click(box('c.txt'));
    await user.pointer({ keys: '[MouseRight]', target: row('c.txt') });
    const menu = screen.getByRole('menu', { name: 'Actions pour 2 éléments' });
    expect(within(menu).queryByRole('menuitem', { name: t.rename })).toBeNull();
    await user.click(within(menu).getByRole('menuitem', { name: t.trash }));
    await waitFor(() => {
      expect(shown('a.txt') || shown('c.txt')).toBe(false);
    });
  });

  it('gives the focus back to the row when the menu closes', async () => {
    const user = userEvent.setup();
    await open();
    const actions = await rowActions('a.txt');
    await user.click(actions);
    await user.keyboard('{Escape}');
    await act(() => Promise.resolve());
    await waitFor(() => {
      expect(document.activeElement).toBe(actions);
    });
  });
});
