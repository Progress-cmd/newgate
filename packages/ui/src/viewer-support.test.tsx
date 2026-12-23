import { act, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Alert, Button, Dialog, useLiveRegion } from './index.ts';

const dialog = () => document.querySelector('dialog') as HTMLDialogElement;

function Fullscreen({ open = true }: { open?: boolean }) {
  return (
    <Dialog
      open={open}
      variant="fullscreen"
      title={<bdi>photo.png</bdi>}
      subtitle={<p>3 sur 12</p>}
      actions={<Button>Fermer</Button>}
      onClose={vi.fn()}
    >
      <p>contenu</p>
    </Dialog>
  );
}

describe('Dialog fullscreen', () => {
  it('names itself after the title and gives it the focus', () => {
    render(<Fullscreen />);
    const title = screen.getByRole('heading', { name: 'photo.png' });
    expect(screen.getByRole('dialog', { name: 'photo.png' })).toBeTruthy();
    expect(title.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(title);
  });

  it('keeps the order title, subtitle, actions, body', () => {
    render(<Fullscreen />);
    expect(dialog().textContent).toBe('photo.png3 sur 12Fermercontenu');
  });

  it('takes the whole screen without the modal box classes, and never lays out the closed dialog', () => {
    render(<Fullscreen />);
    const classes = dialog().className.split(' ');
    expect(classes).toEqual(expect.arrayContaining(['h-dvh', 'w-screen', 'max-w-none']));
    for (const modal of ['m-auto', 'rounded-md', 'border', 'p-4']) {
      expect(classes).not.toContain(modal);
    }
    expect(classes.filter((c) => /^(flex|grid|block)$/.test(c))).toEqual([]);
  });

  it('keeps room for the title: the actions wrap under it rather than crush it', () => {
    render(<Fullscreen />);
    const title = screen.getByRole('heading').parentElement as HTMLElement;
    // 14 rem pour le titre, plus la position (mesuré par les parcours E2E, viewer.e2e.ts).
    expect(title.className).toContain('sm:min-w-[min(24rem,100%)]');
    expect(title.className).toContain('sm:flex-1');
    const header = title.parentElement as HTMLElement;
    expect(header.className.split(' ')).toEqual(expect.arrayContaining(['flex', 'flex-wrap']));
  });

  it('gives the title a line of its own on a phone, the rest sharing the next one', () => {
    render(<Fullscreen />);
    const title = screen.getByRole('heading');
    expect(title.className.split(' ')).toEqual(
      expect.arrayContaining(['max-sm:line-clamp-1', 'max-sm:basis-full']),
    );
    expect((title.parentElement as HTMLElement).className.split(' ')).toContain('max-sm:contents');
  });

  it('lets the actions wrap, so that none leaves a narrow screen with large text', () => {
    render(<Fullscreen />);
    const actions = screen.getByRole('button').parentElement as HTMLElement;
    expect(actions.className.split(' ')).toContain('flex-wrap');
    expect(actions.className.split(' ')).not.toContain('shrink-0');
  });

  it('puts the subtitle beside the title from 640 px', () => {
    render(<Fullscreen />);
    const title = screen.getByRole('heading').parentElement as HTMLElement;
    expect(title.className.split(' ')).toContain('sm:flex');
  });

  it('has no accessibility violation', async () => {
    render(<Fullscreen />);
    const results = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });

  it('keeps the modal presentation by default', () => {
    render(
      <Dialog open title="T" onClose={vi.fn()}>
        ok
      </Dialog>,
    );
    expect(dialog().className).toContain('rounded-md');
    expect(screen.getByRole('heading', { name: 'T' }).hasAttribute('tabindex')).toBe(false);
  });
});

describe('Button aria-disabled', () => {
  it('looks unavailable while staying focusable', () => {
    render(<Button aria-disabled>Suivant</Button>);
    const button = screen.getByRole('button', { name: 'Suivant' });
    expect(button.className).toContain('aria-disabled:cursor-not-allowed');
    expect(button.className).toContain('aria-disabled:opacity-60');
    button.focus();
    expect(document.activeElement).toBe(button);
  });
});

describe('useLiveRegion', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('leaves no timer behind when it goes away before announcing', () => {
    vi.useFakeTimers();
    function Local() {
      const { region, announce } = useLiveRegion();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              announce('Trop tard');
            }}
          >
            annoncer
          </button>
          {region}
        </>
      );
    }
    const { unmount } = render(<Local />);
    act(() => {
      screen.getByRole('button').click();
    });
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('mounts an empty polite region, then announces a repeated message again', () => {
    vi.useFakeTimers();
    function Local() {
      const { region, announce } = useLiveRegion();
      return (
        <>
          <button
            type="button"
            onClick={() => {
              announce('Premier fichier');
            }}
          >
            annoncer
          </button>
          {region}
        </>
      );
    }
    const { container } = render(<Local />);
    const region = container.querySelector('[aria-live="polite"]') as HTMLElement;
    expect(region.getAttribute('aria-atomic')).toBe('true');
    expect(region.textContent).toBe('');
    for (let i = 0; i < 2; i++) {
      act(() => {
        screen.getByRole('button').click();
      });
      expect(region.textContent).toBe('');
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(region.textContent).toBe('Premier fichier');
    }
  });
});

describe('Alert live', () => {
  it('can be shown without announcing itself, when a live region already does', () => {
    render(
      <>
        <Alert tone="error" live={false}>
          panne
        </Alert>
        <Alert tone="info" live={false}>
          lent
        </Alert>
      </>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('panne').className).toContain('border-danger');
  });
});
