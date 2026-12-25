import { LiveRegionProvider } from '@newgate/ui';
import { act, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { createI18n } from '../lib/i18n.ts';
import fr from '../locales/fr.json';
import { LeftFailureContext } from './left-failure.tsx';
import { usePageActions } from './page-actions.tsx';

type Actions = ReturnType<typeof usePageActions>;

function open(elsewhere: (text: string) => void = () => undefined) {
  const seen: Actions[] = [];
  function Probe() {
    const actions = usePageActions('ici');
    useEffect(() => {
      seen.push(actions);
    });
    return <>{actions.toast}</>;
  }
  const view = render(
    <I18nextProvider i18n={createI18n({ storage: localStorage, navigatorLanguages: ['fr-FR'] })}>
      <LiveRegionProvider>
        <LeftFailureContext value={elsewhere}>
          <Probe />
        </LeftFailureContext>
      </LiveRegionProvider>
    </I18nextProvider>,
  );
  return {
    view,
    notify: (...args: Parameters<Actions['notify']>) => {
      act(() => {
        seen.at(-1)?.notify(...args);
      });
    },
  };
}

const click = async (name: string) => {
  await act(async () => {
    screen.getByRole('button', { name }).click();
    await Promise.resolve();
  });
};

describe('page actions: what is done once undo is no longer possible', () => {
  it('waits while the message shows, then goes once when it closes', async () => {
    const settle = vi.fn(() => Promise.resolve());
    const { notify, view } = open();
    notify('Fait.', () => Promise.resolve(), settle);
    expect(settle).not.toHaveBeenCalled();
    await click(fr.common.undo.close);
    expect(settle).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it('never goes once undone', async () => {
    const settle = vi.fn(() => Promise.resolve());
    const undo = vi.fn(() => Promise.resolve());
    const { notify, view } = open();
    notify('Fait.', undo, settle);
    await click(fr.common.undo.action);
    view.unmount();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(settle).not.toHaveBeenCalled();
  });

  it('says on the next page that an undo sent before leaving has failed', async () => {
    let refuse: (error: Error) => void = () => undefined;
    const undo = () =>
      new Promise<void>((_, reject) => {
        refuse = reject;
      });
    const elsewhere = vi.fn();
    const { notify, view } = open(elsewhere);
    notify('Fait.', undo);
    await click(fr.common.undo.action);
    view.unmount();
    await act(async () => {
      refuse(new Error('coupure'));
      await Promise.resolve();
    });
    expect(elsewhere).toHaveBeenCalledTimes(1);
  });

  it('goes at the next action, or when the page is left', () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn<(closing: boolean) => Promise<void>>(() => Promise.resolve());
    const { notify } = open();
    notify('Un.', () => Promise.resolve(), first);
    notify('Deux.', () => Promise.resolve(), second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    act(() => {
      globalThis.dispatchEvent(new Event('pagehide'));
    });
    expect(second).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole('button', { name: fr.common.undo.action })).toBeNull();
  });
});
