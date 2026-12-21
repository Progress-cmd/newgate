import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Dialog } from './index.ts';

const cancel = (dialog: HTMLElement) => {
  const event = new Event('cancel', { cancelable: true });
  fireEvent(dialog, event);
  return event;
};

describe('Dialog dismissible', () => {
  it('lets the browser close on Escape by default', () => {
    render(
      <Dialog open title="T" onClose={vi.fn()}>
        <button type="button">ok</button>
      </Dialog>,
    );
    expect(cancel(document.querySelector('dialog') as HTMLElement).defaultPrevented).toBe(false);
  });

  it('cancels the Escape event while dismissible is false, so the dialog stays open', () => {
    const { rerender } = render(
      <Dialog open dismissible={false} title="T" onClose={vi.fn()}>
        <button type="button">ok</button>
      </Dialog>,
    );
    const dialog = document.querySelector('dialog') as HTMLElement;
    expect(cancel(dialog).defaultPrevented).toBe(true);
    expect(screen.getByRole('dialog', { name: 'T' })).toBeTruthy();
    rerender(
      <Dialog open dismissible title="T" onClose={vi.fn()}>
        <button type="button">ok</button>
      </Dialog>,
    );
    expect(cancel(dialog).defaultPrevented).toBe(false);
  });
});
