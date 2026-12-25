import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../lib/i18n.ts';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import { memoryStorage } from '../../test-support.tsx';
import {
  announceTransitions,
  nextPollDelay,
  POLL_STOP_MS,
  ScanMention,
  type ScanInfo,
  scanPresentation,
  useScanPolling,
} from './scan-status.tsx';

const scan = (over: Partial<ScanInfo> = {}): ScanInfo => ({
  status: 'clean',
  reason: null,
  signature: null,
  released: false,
  mine: true,
  ...over,
});

describe('scanPresentation', () => {
  it('shows nothing for a folder, a clean file or no scan, and allows everything', () => {
    for (const s of [null, scan()]) {
      expect(scanPresentation(s)).toEqual({
        mention: null,
        download: { ok: true },
        editor: true,
        canRelease: false,
        confirmDownload: false,
      });
    }
  });

  it('pending: scanning mention, depositor downloads, others are told why, editor link stays', () => {
    const mine = scanPresentation(scan({ status: 'pending' }));
    expect(mine.mention).toMatchObject({ label: 'pending', tone: 'neutral', icon: 'hourglass' });
    expect(mine.download).toEqual({ ok: true });
    expect(mine.editor).toBe(true);
    expect(mine.canRelease).toBe(false);
    const other = scanPresentation(scan({ status: 'pending', mine: false }));
    expect(other.download).toEqual({ ok: false, reason: 'uploaderOnly' });
    expect(other.editor).toBe(true);
  });

  it('infected: danger mention with the signature, no download, no editor, no release', () => {
    const p = scanPresentation(scan({ status: 'infected', signature: 'Win.Test.X' }));
    expect(p.mention).toMatchObject({
      label: 'infected',
      signature: 'Win.Test.X',
      tone: 'danger',
      icon: 'triangle',
      released: null,
    });
    expect(p.download).toEqual({ ok: false, reason: 'infected' });
    expect(p.editor).toBe(false);
    expect(p.canRelease).toBe(false);
    expect(p.confirmDownload).toBe(false);
  });

  it('infected without a signature uses the short mention', () => {
    const p = scanPresentation(scan({ status: 'infected' }));
    expect(p.mention).toMatchObject({ label: 'infectedNoSignature' });
  });

  it('infected released by the administration: downloadable by the depositor only, after a warning', () => {
    const p = scanPresentation(scan({ status: 'infected', signature: 'S', released: true }));
    expect(p.mention).toMatchObject({ tone: 'danger', released: 'admin' });
    expect(p.download).toEqual({ ok: true });
    expect(p.confirmDownload).toBe(true);
    expect(p.editor).toBe(false);
    expect(p.canRelease).toBe(false);
    const other = scanPresentation(
      scan({ status: 'infected', signature: 'S', released: true, mine: false }),
    );
    expect(other.download).toEqual({ ok: false, reason: 'infected' });
  });

  it.each([
    ['encrypted', 'warning'],
    ['bomb', 'warning'],
    ['limits', 'warning'],
  ] as const)('unscannable %s: warning mention, release first', (reason, tone) => {
    const p = scanPresentation(scan({ status: 'unscannable', reason }));
    expect(p.mention).toMatchObject({ label: reason, tone, icon: 'unknown', released: null });
    expect(p.download).toEqual({ ok: false, reason: 'releaseFirst' });
    expect(p.editor).toBe(false);
    expect(p.canRelease).toBe(true);
    const other = scanPresentation(scan({ status: 'unscannable', reason, mine: false }));
    expect(other.download).toEqual({ ok: false, reason: 'unscannable' });
    expect(other.canRelease).toBe(false);
  });

  it('unscannable released: self-release mention, downloadable by the depositor, no release action', () => {
    const p = scanPresentation(
      scan({ status: 'unscannable', reason: 'encrypted', released: true }),
    );
    expect(p.mention).toMatchObject({ tone: 'neutral', icon: 'released', released: 'self' });
    expect(p.download).toEqual({ ok: true });
    expect(p.confirmDownload).toBe(false);
    expect(p.canRelease).toBe(false);
    expect(p.editor).toBe(false);
    const other = scanPresentation(
      scan({ status: 'unscannable', reason: 'encrypted', released: true, mine: false }),
    );
    expect(other.download).toEqual({ ok: false, reason: 'unscannable' });
  });

  it('protected here: nothing to release, downloadable by who made it', () => {
    const own = { status: 'unscannable', reason: 'protected', released: true } as const;
    const p = scanPresentation(scan(own));
    expect(p.mention).toEqual({
      label: 'protected',
      tone: 'neutral',
      icon: 'lock',
      released: null,
    });
    expect([p.download, p.canRelease, p.editor]).toEqual([{ ok: true }, false, false]);
    expect(scanPresentation(scan({ ...own, mine: false })).download).toEqual({
      ok: false,
      reason: 'uploaderOnlyAlways',
    });
  });

  it('too_large: informative mention, depositor downloads without release, others are told', () => {
    const p = scanPresentation(scan({ status: 'unscannable', reason: 'too_large' }));
    expect(p.mention).toMatchObject({ label: 'tooLarge', tone: 'neutral', icon: 'minus' });
    expect(p.download).toEqual({ ok: true });
    expect(p.canRelease).toBe(false);
    expect(p.editor).toBe(false);
    const other = scanPresentation(
      scan({ status: 'unscannable', reason: 'too_large', mine: false }),
    );
    expect(other.download).toEqual({ ok: false, reason: 'uploaderOnlyAlways' });
  });
});

describe('nextPollDelay', () => {
  it('starts at 3 s, spreads out up to 30 s, and stops after 10 minutes', () => {
    expect(nextPollDelay(0)).toBe(3_000);
    expect(nextPollDelay(29_000)).toBe(3_000);
    const delays = [30_000, 60_000, 90_000, 120_000, 300_000, 599_000].map(nextPollDelay);
    expect(delays).toEqual([6_000, 12_000, 24_000, 30_000, 30_000, 30_000]);
    expect(POLL_STOP_MS).toBe(600_000);
    expect(nextPollDelay(600_000)).toBeNull();
  });
});

function Poller({ active, poll }: { active: boolean; poll: () => void }) {
  useScanPolling(active, poll);
  return null;
}

describe('useScanPolling', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks nothing while the tab is hidden, and at once when it comes back', () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, 'visibilityState', 'get');
    const show = (value: DocumentVisibilityState) => {
      state.mockReturnValue(value);
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    };
    const poll = vi.fn();
    const { rerender } = render(<Poller active poll={poll} />);
    show('hidden');
    act(() => {
      vi.advanceTimersByTime(2 * POLL_STOP_MS);
    });
    expect(poll).not.toHaveBeenCalled();
    show('visible');
    expect(poll).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(poll).toHaveBeenCalledTimes(2);
    rerender(<Poller active={false} poll={poll} />);
    show('hidden');
    show('visible');
    expect(poll).toHaveBeenCalledTimes(2);
    state.mockRestore();
  });

  it('polls every 3 s while active, spreads out, and stops after 10 minutes', () => {
    vi.useFakeTimers();
    const poll = vi.fn();
    render(<Poller active poll={poll} />);
    expect(poll).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2_999);
    });
    expect(poll).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(poll).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(27_000);
    });
    expect(poll).toHaveBeenCalledTimes(10);
    // Ensuite plus espacé : jamais plus d'un appel toutes les 6 s entre 30 s et 60 s.
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(poll.mock.calls.length).toBeLessThanOrEqual(10 + 5);
    act(() => {
      vi.advanceTimersByTime(POLL_STOP_MS);
    });
    const total = poll.mock.calls.length;
    act(() => {
      vi.advanceTimersByTime(POLL_STOP_MS);
    });
    expect(poll).toHaveBeenCalledTimes(total);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does nothing when nothing is pending, and stops as soon as nothing is', () => {
    vi.useFakeTimers();
    const poll = vi.fn();
    const view = render(<Poller active={false} poll={poll} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(poll).not.toHaveBeenCalled();
    view.rerender(<Poller active poll={poll} />);
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(poll).toHaveBeenCalledTimes(1);
    view.rerender(<Poller active={false} poll={poll} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(poll).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('announceTransitions', () => {
  const t = (lang: 'fr' | 'en') =>
    createI18n({ storage: memoryStorage(), navigatorLanguages: [lang] }).t;
  const move = (name: string, status: ScanInfo['status'], reason: ScanInfo['reason'] = null) => ({
    name,
    to: scan({ status, reason }),
  });

  it('says nothing when nothing changed', () => {
    expect(announceTransitions(t('fr'), [])).toBeNull();
  });

  it('announces one transition per status, in a sentence', () => {
    const f = t('fr');
    expect(announceTransitions(f, [move('a.pdf', 'clean')])).toBe(
      '« a.pdf » : analyse terminée, aucune menace.',
    );
    expect(announceTransitions(f, [move('a.pdf', 'infected')])).toBe(
      '« a.pdf » : menace détectée. Le fichier est bloqué.',
    );
    expect(announceTransitions(f, [move('a.zip', 'unscannable', 'encrypted')])).toBe(
      '« a.zip » : analyse impossible, archive protégée par mot de passe.',
    );
    expect(announceTransitions(t('en'), [move('a.pdf', 'clean')])).toBe(
      '“a.pdf”: scan finished, no threat found.',
    );
  });

  it('groups several transitions into one message', () => {
    expect(
      announceTransitions(t('fr'), [move('a', 'clean'), move('b', 'clean'), move('c', 'infected')]),
    ).toBe('3 fichiers analysés : 2 sans menace, 1 menace détectée.');
    expect(
      announceTransitions(t('fr'), [move('a', 'clean'), move('z', 'unscannable', 'limits')]),
    ).toBe('2 fichiers analysés : 1 sans menace, 1 non analysable.');
  });
});

describe('ScanMention', () => {
  // Sous le titre « Menace détectée » (visionneuse) : la signature seule, et la libération quand il y en a une.
  it.each([
    ['nothing without a signature nor a release', null, false, ''],
    ['the release even without a signature', null, true, fr.drive.scan.releasedByAdmin],
    ['the signature alone', 'Win.Test.X', false, 'Win.Test.X'],
    ['both', 'Win.Test.X', true, `Win.Test.X · ${fr.drive.scan.releasedByAdmin}`],
  ])('signatureOnly shows %s', async (_case, signature, released, text) => {
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr'] });
    const { I18nextProvider } = await import('react-i18next');
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <ScanMention scan={scan({ status: 'infected', signature, released })} signatureOnly />
      </I18nextProvider>,
    );
    expect(container.textContent).toBe(text);
  });

  it('shows the signature as plain text, never as markup', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr'] });
    const { I18nextProvider } = await import('react-i18next');
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <ScanMention scan={scan({ status: 'infected', signature: hostile })} />
      </I18nextProvider>,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain(`Menace détectée : ${hostile}`);
    expect(container.querySelector('bdi')?.getAttribute('dir')).toBe('ltr');
  });

  it('renders every mention as text and hides its icon', async () => {
    const i18n = createI18n({ storage: memoryStorage(), navigatorLanguages: ['fr'] });
    const { I18nextProvider } = await import('react-i18next');
    const cases: [ScanInfo, string][] = [
      [scan({ status: 'pending' }), fr.drive.scan.pending],
      [scan({ status: 'unscannable', reason: 'encrypted' }), fr.drive.scan.encrypted],
      [scan({ status: 'unscannable', reason: 'bomb' }), fr.drive.scan.bomb],
      [scan({ status: 'unscannable', reason: 'limits' }), fr.drive.scan.limits],
      [scan({ status: 'unscannable', reason: 'too_large' }), fr.drive.scan.tooLarge],
      [
        scan({ status: 'unscannable', reason: 'encrypted', released: true }),
        `${fr.drive.scan.encrypted} · ${fr.drive.scan.released}`,
      ],
    ];
    for (const [value, text] of cases) {
      const { container, unmount } = render(
        <I18nextProvider i18n={i18n}>
          <ScanMention scan={value} />
        </I18nextProvider>,
      );
      expect(container.textContent).toBe(text);
      expect(container.querySelector('svg')?.closest('[aria-hidden="true"]')).not.toBeNull();
      unmount();
    }
    expect(screen.queryByRole('alert')).toBeNull();
    expect(en.drive.scan.pending).toBe('Scanning');
  });
});
