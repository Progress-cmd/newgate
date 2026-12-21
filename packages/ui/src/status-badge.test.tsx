import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Menu, MenuContent, MenuItem, MenuTrigger, StatusBadge } from './index.ts';

describe('StatusBadge', () => {
  it('shows its text, hides its icon from assistive technology, and wraps', () => {
    const { container } = render(
      <StatusBadge tone="warning" icon={<svg data-testid="icon" />}>
        Archive suspecte
      </StatusBadge>,
    );
    expect(screen.getByText('Archive suspecte')).toBeTruthy();
    expect(screen.getByTestId('icon').closest('[aria-hidden="true"]')).not.toBeNull();
    const badge = container.firstElementChild as HTMLElement;
    expect(badge.className).toContain('border');
    expect(badge.className).not.toMatch(/\bwhitespace-nowrap\b/);
  });

  it.each([
    ['neutral', 'text-muted'],
    ['warning', 'text-warning-text'],
    ['danger', 'text-danger-text'],
  ] as const)('tone %s uses the %s colour', (tone, cls) => {
    const { container } = render(<StatusBadge tone={tone}>x</StatusBadge>);
    expect((container.firstElementChild as HTMLElement).className).toContain(cls);
  });
});

describe('MenuItem unavailableReason', () => {
  const open = async (onSelect: () => void) => {
    const user = userEvent.setup();
    render(
      <Menu>
        <MenuTrigger>Actions</MenuTrigger>
        <MenuContent>
          <MenuItem unavailableReason="Raison visible" onSelect={onSelect}>
            Télécharger
          </MenuItem>
          <MenuItem>Renommer</MenuItem>
        </MenuContent>
      </Menu>,
    );
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    return user;
  };

  it('stays focusable, aria-disabled, with a visible reason that describes it', async () => {
    await open(() => {});
    const item = screen.getByRole('menuitem', { name: /Télécharger/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.hasAttribute('data-disabled')).toBe(false);
    const reason = screen.getByText('Raison visible');
    expect(reason.id).not.toBe('');
    expect(item.getAttribute('aria-describedby')).toBe(reason.id);
  });

  it('is reachable with the keyboard, does nothing on Enter and keeps the menu open', async () => {
    const onSelect = vi.fn();
    const user = await open(onSelect);
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.textContent).toContain('Télécharger');
    await user.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('does nothing when clicked and keeps the menu open', async () => {
    const onSelect = vi.fn();
    const user = await open(onSelect);
    await user.click(screen.getByRole('menuitem', { name: /Télécharger/ }));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole('menu')).toBeTruthy();
  });

  it('keeps the reason readable on the accent background when the item is highlighted', async () => {
    await open(() => {});
    const item = screen.getByRole('menuitem', { name: /Télécharger/ });
    expect(item.className.split(' ')).toContain('group');
    expect(screen.getByText('Raison visible').className.split(' ')).toContain(
      'group-data-[highlighted]:text-accent-text',
    );
  });

  it('leaves an ordinary item without aria-disabled', async () => {
    await open(() => {});
    const item = screen.getByRole('menuitem', { name: 'Renommer' });
    expect(item.hasAttribute('aria-disabled')).toBe(false);
    expect(item.hasAttribute('aria-describedby')).toBe(false);
  });
});
