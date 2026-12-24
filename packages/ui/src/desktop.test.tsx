// Composants des applis complètes (D-101, D-102) : menu au point cliqué, message avec action, zone de dépôt.
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DropZone,
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuTrigger,
  PointMenu,
  Toast,
} from './index.ts';

afterEach(() => {
  vi.useRealTimers();
});

async function axeViolations(): Promise<string[]> {
  const results = await axe.run(document.body, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}

function RowWithMenu({ onRename }: { onRename: () => void }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setAt(at === null ? { x: 10, y: 20 } : null);
        }}
      >
        Actions
      </button>
      <PointMenu
        at={at}
        label="Actions pour a.txt"
        keepOpenFor={(target) => target.textContent === 'Actions'}
        onClose={() => {
          setAt(null);
        }}
      >
        <MenuItem onSelect={onRename}>Renommer</MenuItem>
        <MenuItem>Déplacer</MenuItem>
      </PointMenu>
    </>
  );
}

describe('PointMenu', () => {
  it('opens as a named menu, runs an entry and closes', async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    render(<RowWithMenu onRename={onRename} />);
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menu', { name: 'Actions pour a.txt' })).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('menuitem', { name: 'Renommer' }));
    expect(onRename).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('closes on Escape, on a page scroll and with its own button', async () => {
    const user = userEvent.setup();
    render(<RowWithMenu onRename={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Actions' });
    await user.click(button);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(button);
    // L'annonce tardive d'un défilement déjà fini.
    fireEvent.scroll(window);
    expect(screen.getByRole('menu')).toBeTruthy();
    vi.stubGlobal('scrollY', 200);
    fireEvent.scroll(window);
    expect(screen.queryByRole('menu')).toBeNull();
    vi.unstubAllGlobals();
    await user.click(button);
    await user.click(button);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('stays open when the page itself changes height, then closes on a real scroll', async () => {
    const user = userEvent.setup();
    const height = vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1300);
    vi.stubGlobal('scrollY', 600);
    render(<RowWithMenu onRename={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    // Des lignes perdent leur étiquette : la page raccourcit et le navigateur la remonte.
    height.mockReturnValue(1100);
    vi.stubGlobal('scrollY', 400);
    fireEvent.scroll(window);
    expect(screen.getByRole('menu')).toBeTruthy();
    vi.stubGlobal('scrollY', 380);
    fireEvent.scroll(window);
    expect(screen.queryByRole('menu')).toBeNull();
    vi.unstubAllGlobals();
    height.mockRestore();
  });

  it('is walked with the arrows once opened from the keyboard', async () => {
    const user = userEvent.setup();
    render(<RowWithMenu onRename={vi.fn()} />);
    screen.getByRole('button', { name: 'Actions' }).focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement?.textContent).toBe('Renommer');
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toBe('Déplacer');
  });
});

describe('MenuCheckboxItem', () => {
  it('says its state and changes it', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Menu>
        <MenuTrigger>Compte</MenuTrigger>
        <MenuContent>
          <MenuCheckboxItem checked onCheckedChange={onChange}>
            Raccourcis
          </MenuCheckboxItem>
        </MenuContent>
      </Menu>,
    );
    await user.click(screen.getByRole('button', { name: 'Compte' }));
    const item = screen.getByRole('menuitemcheckbox', { name: 'Raccourcis' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    await user.click(item);
    expect(onChange).toHaveBeenCalledWith(false);
  });
});

describe('Toast', () => {
  const open = (onAction = vi.fn()) => {
    const onClose = vi.fn();
    render(
      <Toast
        message="« a.txt » mis à la corbeille."
        action={{ label: 'Annuler', onAction }}
        closeLabel="Fermer le message"
        onClose={onClose}
      />,
    );
    return { onClose, onAction };
  };

  it('leaves after 10 seconds', () => {
    vi.useFakeTimers();
    const { onClose } = open();
    act(() => {
      vi.advanceTimersByTime(9_900);
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays while it has the focus or the pointer, then 10 seconds more', () => {
    vi.useFakeTimers();
    const { onClose } = open();
    const undo = screen.getByRole('button', { name: 'Annuler' });
    act(() => {
      undo.focus();
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    fireEvent.pointerEnter(undo.closest('[data-toast]') as Element);
    act(() => {
      undo.blur();
    });
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerLeave(undo.closest('[data-toast]') as Element);
    act(() => {
      vi.advanceTimersByTime(9_900);
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('offers its action and a way to close it', async () => {
    const user = userEvent.setup();
    const { onClose, onAction } = open();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(onAction).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Fermer le message' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(await axeViolations()).toEqual([]);
  });
});

describe('DropZone', () => {
  it('says on what the files were dropped', () => {
    const onDrop = vi.fn();
    render(
      <DropZone hint="Glissez" activeLabel="Déposez" onDrop={onDrop}>
        <p>Dossier</p>
      </DropZone>,
    );
    fireEvent.drop(screen.getByText('Dossier'), { dataTransfer: { types: ['Files'] } });
    expect(onDrop).toHaveBeenCalledOnce();
    expect(onDrop.mock.calls[0]?.[1]).toBe(screen.getByText('Dossier'));
  });

  it('ignores a drag that carries no file', () => {
    render(
      <DropZone hint="Glissez" activeLabel="Déposez" onDrop={vi.fn()}>
        <p>Dossier</p>
      </DropZone>,
    );
    fireEvent.dragEnter(screen.getByText('Dossier'), {
      dataTransfer: { types: ['application/x-newgate-nodes'] },
    });
    expect(screen.queryByText('Déposez')).toBeNull();
  });
});
