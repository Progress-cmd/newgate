import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import {
  Alert,
  Button,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
  SkipLink,
  Spinner,
} from './index.ts';

async function axeViolations(container: Element): Promise<string[]> {
  const results = await axe.run(container, {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    // jsdom ne calcule pas les styles : le contraste est vérifié sur les jetons et en E2E.
    rules: { 'color-contrast': { enabled: false } },
  });
  return results.violations.map((v) => `${v.id}: ${v.help}`);
}

function AccountMenu({ onSelect }: { onSelect: () => void }) {
  return (
    <Menu>
      <MenuTrigger>Alice</MenuTrigger>
      <MenuContent>
        <MenuLabel>alice@acme.test</MenuLabel>
        <MenuRadioGroup value="fr">
          <MenuRadioItem value="fr">Français</MenuRadioItem>
          <MenuRadioItem value="en">English</MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem onSelect={onSelect}>Se déconnecter</MenuItem>
      </MenuContent>
    </Menu>
  );
}

describe('Button', () => {
  it('defaults to type=button', () => {
    render(<Button>Enregistrer</Button>);
    expect(screen.getByRole('button', { name: 'Enregistrer' }).getAttribute('type')).toBe('button');
  });

  it('keeps an explicit type', () => {
    render(<Button type="submit">Envoyer</Button>);
    expect(screen.getByRole('button', { name: 'Envoyer' }).getAttribute('type')).toBe('submit');
  });

  it('supports asChild', () => {
    render(
      <Button asChild variant="secondary">
        <a href="/source">Code source</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Code source' });
    expect(link.getAttribute('href')).toBe('/source');
    expect(link.className).not.toBe('');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Menu', () => {
  it('has a trigger that looks like the primary button, without competing colours', () => {
    render(
      <>
        <Button>Bouton</Button>
        <Menu>
          <MenuTrigger variant="primary">Nouveau</MenuTrigger>
        </Menu>
        <Menu>
          <MenuTrigger>Compte</MenuTrigger>
        </Menu>
      </>,
    );
    const classes = (name: string) => screen.getByRole('button', { name }).className.split(' ');
    expect(classes('Nouveau')).toEqual(classes('Bouton'));
    expect(classes('Nouveau')).not.toContain('text-text');
    expect(classes('Compte')).toContain('text-text');
  });

  it('opens with Enter, moves with arrows, closes with Escape and returns focus', async () => {
    const user = userEvent.setup();
    render(<AccountMenu onSelect={() => {}} />);
    const trigger = screen.getByRole('button', { name: 'Alice' });

    trigger.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByText('alice@acme.test')).toBeTruthy();

    await user.keyboard('{ArrowDown}');
    const focused = document.activeElement;
    expect(focused?.getAttribute('role')).toMatch(/^menuitem/);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('injects no <style> element when open (strict CSP: style-src self)', async () => {
    const user = userEvent.setup();
    render(<AccountMenu onSelect={() => {}} />);
    const before = document.querySelectorAll('style').length;
    await user.click(screen.getByRole('button', { name: 'Alice' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(document.querySelectorAll('style').length).toBe(before);
  });

  it('highlights the focused item with the accent colours (visible focus, WCAG 2.4.7)', async () => {
    // jsdom ne calcule pas les styles : on vérifie les classes, le contraste est testé sur les jetons
    // (accent-text sur accent ≥ 4.5:1, accent sur bg ≥ 4.5:1).
    const user = userEvent.setup();
    render(<AccountMenu onSelect={() => {}} />);
    screen.getByRole('button', { name: 'Alice' }).focus();
    await user.keyboard('{Enter}{ArrowDown}');
    const focused = document.activeElement;
    expect(focused?.hasAttribute('data-highlighted')).toBe(true);
    expect(focused?.className).toContain('data-[highlighted]:bg-accent');
    expect(focused?.className).toContain('data-[highlighted]:text-accent-text');
  });

  it('exposes the language choice as radio items', async () => {
    const user = userEvent.setup();
    render(<AccountMenu onSelect={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Alice' }));
    const fr = screen.getByRole('menuitemradio', { name: 'Français' });
    const en = screen.getByRole('menuitemradio', { name: 'English' });
    expect(fr.getAttribute('aria-checked')).toBe('true');
    expect(en.getAttribute('aria-checked')).toBe('false');
  });

  it('calls onSelect when an item is chosen with the keyboard', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<AccountMenu onSelect={onSelect} />);
    screen.getByRole('button', { name: 'Alice' }).focus();
    await user.keyboard('{Enter}');
    screen.getByRole('menuitem', { name: 'Se déconnecter' }).focus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledOnce();
  });
});

describe('SkipLink', () => {
  it('points to its target and moves focus there', async () => {
    const user = userEvent.setup();
    render(
      <>
        <SkipLink targetId="contenu">Aller au contenu</SkipLink>
        <main id="contenu">Bienvenue</main>
      </>,
    );
    const link = screen.getByRole('link', { name: 'Aller au contenu' });
    expect(link.getAttribute('href')).toBe('#contenu');
    await user.click(link);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});

describe('Spinner', () => {
  it('exposes a status with its label', () => {
    render(<Spinner label="Chargement…" />);
    expect(screen.getByRole('status').textContent).toContain('Chargement…');
  });
});

describe('Alert', () => {
  it('uses role=alert for an error', () => {
    render(<Alert tone="error">Connexion refusée</Alert>);
    expect(screen.getByRole('alert').textContent).toBe('Connexion refusée');
  });

  it('uses role=status for an information', () => {
    render(<Alert tone="info">Vous êtes déconnecté</Alert>);
    expect(screen.getByRole('status').textContent).toBe('Vous êtes déconnecté');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('accessibility', () => {
  it('components have no axe violations', async () => {
    const { container } = render(
      <>
        <SkipLink targetId="contenu">Aller au contenu</SkipLink>
        <header>
          <AccountMenu onSelect={() => {}} />
        </header>
        <main id="contenu">
          <Button>Enregistrer</Button>
          <Spinner label="Chargement…" />
          <Alert tone="error">Connexion refusée</Alert>
        </main>
      </>,
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it('open menu has no axe violations', async () => {
    const user = userEvent.setup();
    render(<AccountMenu onSelect={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Alice' }));
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
