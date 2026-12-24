// Réponse d'absence (D-109) : écrire, relire, activer, voir qu'elle est active, arrêter.
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail.absence;
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const day = (offset: number) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone }).format(Date.now() + offset * 86_400_000);

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

type Mail = ReturnType<typeof fakeMail>;
function open(change?: (mail: Mail) => void) {
  const mail = fakeMail();
  change?.(mail);
  return { mail, view: renderApp({ path: '/mail', api: mail.api }), user: userEvent.setup() };
}
const away =
  (change: object = {}) =>
  (mail: Mail) => {
    Object.assign(mail.absence, {
      state: 'active',
      firstDay: day(-1),
      lastDay: day(5),
      subject: 'Absente',
      text: 'Je reviens lundi.',
      ...change,
    });
  };
const press = async (user: ReturnType<typeof userEvent.setup>, name: string) =>
  user.click(await screen.findByRole('button', { name }));
const dialog = async () => within(await screen.findByRole('dialog'));

describe('absence', () => {
  it('is written, read over, then turned on, and Mail says so', async () => {
    const { user, mail } = open();
    await screen.findByRole('button', { name: t.title });
    expect(screen.queryByText(/réponse d'absence est active/)).toBeNull();
    await press(user, t.title);
    const form = await dialog();
    expect(await form.findByText(t.strangers)).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>(t.firstDay).value).toBe(day(0));
    expect(form.getByLabelText<HTMLInputElement>(t.subject).value).toBe(t.defaultSubject);
    const last = form.getByLabelText(t.lastDay);
    await user.type(last, day(4));
    await user.type(form.getByLabelText(t.text), 'De retour lundi.');
    expect(await axeViolations()).toEqual([]);
    await user.click(form.getByRole('button', { name: t.preview }));

    // Rien n'est écrit avant la relecture.
    expect(await form.findByText('De retour lundi.')).toBeTruthy();
    expect(mail.api.setAbsence).not.toHaveBeenCalled();
    await user.click(form.getByRole('button', { name: t.back }));
    expect(form.getByLabelText<HTMLInputElement>(t.text).value).toBe('De retour lundi.');
    await user.click(form.getByRole('button', { name: t.preview }));
    expect(await axeViolations()).toEqual([]);
    await user.click(form.getByRole('button', { name: t.activate }));

    expect(await screen.findByText(/réponse d'absence est active jusqu'au/)).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mail.api.setAbsence).toHaveBeenCalledWith({
      firstDay: day(0),
      lastDay: day(4),
      timeZone,
      subject: t.defaultSubject,
      text: 'De retour lundi.',
    });
  });

  it('stops from the banner, and keeps the text for next time', async () => {
    const { user, mail } = open(away());
    await press(user, t.stopNamed);
    await waitFor(() => {
      expect(screen.queryByText(/réponse d'absence est active/)).toBeNull();
    });
    expect(mail.api.stopAbsence).toHaveBeenCalledOnce();
    expect(document.activeElement?.tagName).toBe('H1');
    await press(user, t.title);
    const form = await dialog();
    expect((await form.findByLabelText<HTMLInputElement>(t.text)).value).toBe('Je reviens lundi.');
    // Les dates d'une absence finie ne servent plus.
    expect(form.getByLabelText<HTMLInputElement>(t.firstDay).value).toBe(day(0));
    expect(form.getByLabelText<HTMLInputElement>(t.lastDay).value).toBe('');
  });

  it('says in the banner that stopping failed, and stays', async () => {
    const { user } = open((mail) => {
      away({ lastDay: null })(mail);
      vi.mocked(mail.api.stopAbsence).mockRejectedValueOnce(
        new ApiError(503, '/problems/unavailable'),
      );
    });
    await press(user, t.stopNamed);
    expect(await screen.findByText(fr.problems.unavailable)).toBeTruthy();
    expect(screen.getByText(t.bannerOpen)).toBeTruthy();
  });

  it('changes a planned one, and warns that a changed one answers again', async () => {
    const { user } = open(away({ state: 'planned', firstDay: day(2) }));
    await press(user, t.title);
    expect(screen.getByText(/réponse d'absence commencera le/)).toBeTruthy();
    const form = await dialog();
    expect(await form.findByText(t.again)).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>(t.firstDay).value).toBe(day(2));
    await user.click(form.getByRole('button', { name: t.preview }));
    expect(form.getByRole('button', { name: t.save })).toBeTruthy();
    await user.click(form.getByRole('button', { name: t.back }));
    expect(document.activeElement).toBe(form.getByLabelText(t.firstDay));
    await user.click(form.getByRole('button', { name: t.stop }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('keeps the days and the zone chosen at home when read abroad', async () => {
    const home = timeZone === 'Asia/Tokyo' ? 'Europe/Paris' : 'Asia/Tokyo';
    const { user, mail } = open(away({ timeZone: home }));
    await press(user, t.title);
    const form = await dialog();
    expect(await form.findByText(t.zone.replace('{{zone}}', home))).toBeTruthy();
    await user.click(form.getByRole('button', { name: t.preview }));
    await user.click(form.getByRole('button', { name: t.save }));
    expect(mail.api.setAbsence).toHaveBeenCalledWith(
      expect.objectContaining({ firstDay: day(-1), lastDay: day(5), timeZone: home }),
    );
  });

  it('waits for what another device has just written', async () => {
    const { user, mail } = open(away({ text: 'Ancien texte.' }));
    await screen.findByText(/réponse d'absence est active/);
    mail.absence.text = 'Écrit sur le téléphone.';
    await press(user, t.title);
    const form = await dialog();
    expect((await form.findByLabelText<HTMLInputElement>(t.text)).value).toBe(
      'Écrit sur le téléphone.',
    );
  });

  it('keeps what is being typed when a later reading fails', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { mail } = open(away());
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await press(user, t.title);
      const form = await dialog();
      await user.type(await form.findByLabelText(t.text), ' Merci.');
      vi.mocked(mail.api.getAbsence).mockRejectedValue(new ApiError(503, '/problems/unavailable'));
      const before = vi.mocked(mail.api.getAbsence).mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(6 * 60_000));
      expect(vi.mocked(mail.api.getAbsence).mock.calls.length).toBeGreaterThan(before);
      expect(form.getByLabelText<HTMLInputElement>(t.text).value).toBe('Je reviens lundi. Merci.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a text too long before the preview, counted in bytes', async () => {
    const { user } = open(away({ state: 'off', text: 'é'.repeat(1003) }));
    await press(user, t.title);
    const form = await dialog();
    const text = await form.findByLabelText(t.text);
    expect(form.getByText(/retirez environ 6 caractères/)).toBeTruthy();
    expect(text.getAttribute('aria-invalid')).toBe('true');
    await user.click(form.getByRole('button', { name: t.preview }));
    expect(form.queryByRole('button', { name: t.activate })).toBeNull();
    expect(document.activeElement).toBe(text);
  });

  it('comes back to the form with the answer of the server', async () => {
    const { user } = open((mail) => {
      away({ state: 'off' })(mail);
      vi.mocked(mail.api.setAbsence).mockRejectedValueOnce(
        new ApiError(400, '/problems/absence-over'),
      );
    });
    await press(user, t.title);
    const form = await dialog();
    await user.click(await form.findByRole('button', { name: t.preview }));
    await user.click(form.getByRole('button', { name: t.activate }));
    expect(await form.findByText(fr.problems['absence-over'])).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>(t.text).value).toBe('Je reviens lundi.');
  });

  it('leaves Mail alone when it cannot be read, and says so in the dialog', async () => {
    const { user } = open((mail) => {
      vi.mocked(mail.api.getAbsence).mockRejectedValue(new ApiError(503, '/problems/unavailable'));
    });
    await screen.findByRole('button', { name: t.title });
    expect(screen.queryByText(fr.problems.unavailable)).toBeNull();
    await press(user, t.title);
    const form = await dialog();
    expect(await form.findByText(fr.problems.unavailable)).toBeTruthy();
    expect(form.queryByLabelText(t.text)).toBeNull();
  });
});
