// Invitations reçues (D-110) : ce que dit la carte, et rien qui parte ou n'entre dans l'agenda sans un clic.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type InvitationView, type ReceivedInvitation } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail.invitation;

beforeAll(async () => {
  await import('./pages.tsx');
  await import('./invitation-card.tsx');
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

const FILE: ReceivedInvitation = {
  ics: 'BEGIN:VCALENDAR…',
  organizer: { name: 'Paul Martin', email: 'paul@example.org' },
  answerAs: 'alice@newgate.localhost',
  answer: null,
};
const VIEW: InvitationView = {
  method: 'request',
  title: 'Réunion de chantier',
  start: '2027-01-12T14:00:00',
  end: '2027-01-12T15:00:00',
  allDay: false,
  location: 'Mairie, salle 2',
  recurring: false,
  recurrence: null,
  single: false,
  mine: false,
  organizer: 'paul@example.org',
  invitedAs: 'alice@newgate.localhost',
  guest: null,
  existing: null,
  conflict: null,
};
const HELD = { eventId: 'e1', calendarId: 'c1', answer: 'accepted', state: 'current' } as const;

type Mail = ReturnType<typeof fakeMail>;
function open(
  { file = {}, view = {} }: { file?: Partial<ReceivedInvitation>; view?: object | null } = {},
  change?: (mail: Mail) => void,
) {
  const mail = fakeMail(2);
  const message = mail.messages.get('m1');
  if (message === undefined) throw new Error('m1');
  message.from = [{ name: 'Paul Martin', email: 'paul@example.org' }];
  message.invitation = {
    file: { ...FILE, ...file },
    view: view === null ? null : { ...VIEW, ...view },
  };
  change?.(mail);
  renderApp({ path: '/mail/inbox/m1', api: mail.api });
  return { mail, user: userEvent.setup() };
}
const card = async (name = VIEW.title) => within(await screen.findByRole('region', { name }));
type Card = Awaited<ReturnType<typeof card>>;
const button = (c: Card, name: string) => c.getByRole('button', { name });
const buttons = (c: Card) => c.queryAllByRole('button').map((b) => b.textContent);

describe('invitation card', () => {
  it('says what, when, where, who, and where the answer would go, and does nothing by itself', async () => {
    const { mail } = open({
      view: { conflict: { title: 'Dentiste', start: '2027-01-12T14:30:00' } },
    });
    const c = await card();
    expect(c.getByText(/mardi 12 janvier 2027/)).toBeTruthy();
    expect(c.getByText('Mairie, salle 2')).toBeTruthy();
    expect(c.getByText(/Dentiste/).textContent).toContain('14:30');
    expect(c.getByText(/Une réponse partira/).textContent).toBe(
      'Une réponse partira à paul@example.org, depuis alice@newgate.localhost.',
    );
    expect(c.queryByText(/Ce message vient de/)).toBeNull();
    expect(buttons(c)).toEqual([t.accept, t.maybe, t.decline]);
    expect(mail.api.applyInvitation).not.toHaveBeenCalled();
    expect(mail.api.answerInvitation).not.toHaveBeenCalled();
    expect(await axeViolations()).toEqual([]);
  });

  it('adds the event, then answers, and says both', async () => {
    const { mail, user } = open();
    const c = await card();
    await user.click(button(c, t.accept));
    expect(await c.findByText(t.answered.accepted)).toBeTruthy();
    expect(c.getByText(t.held)).toBeTruthy();
    expect(button(c, t.accept).getAttribute('aria-pressed')).toBe('true');
    expect(mail.api.applyInvitation).toHaveBeenCalledWith(expect.any(Blob), {
      answer: 'accepted',
    });
    expect(mail.api.answerInvitation).toHaveBeenCalledExactlyOnceWith('m1', 'accepted');
    expect(document.activeElement).toBe(button(c, t.accept));

    await user.click(button(c, t.decline));
    expect(await c.findByText(t.answered.declined)).toBeTruthy();
    expect(c.queryByText(t.held)).toBeNull();
    // La réponse est partie : seul un autre choix en enverra une.
    expect(
      c.getByText(
        'Un autre choix enverra une nouvelle réponse à paul@example.org, depuis alice@newgate.localhost.',
      ),
    ).toBeTruthy();
  });

  it('offers to send the answer again when only the answer failed', async () => {
    const { mail, user } = open({}, ({ api }) => {
      api.answerInvitation.mockRejectedValueOnce(new ApiError(429, '/problems/send-limit-reached'));
    });
    const c = await card();
    await user.click(button(c, t.accept));
    const alert = await c.findByRole('alert');
    expect(alert.textContent).toContain(t.notSent);
    expect(alert.textContent).toContain(fr.problems['send-limit-reached']);
    await user.click(button(c, t.sendAgain));
    expect(await c.findByText(t.answered.accepted)).toBeTruthy();
    expect(c.queryByRole('alert')).toBeNull();
    expect(mail.api.applyInvitation).toHaveBeenCalledTimes(1);
    expect(mail.api.answerInvitation).toHaveBeenCalledTimes(2);
  });

  it('knows that a full mailbox sent nothing (D-120)', async () => {
    const { user } = open({}, ({ api }) => {
      api.answerInvitation.mockRejectedValueOnce(new ApiError(507, '/problems/mailbox-full'));
    });
    const c = await card();
    await user.click(button(c, t.accept));
    const alert = await c.findByRole('alert');
    expect(alert.textContent).toContain(t.notSent);
    expect(alert.textContent).toContain(fr.problems['mailbox-full']);
  });

  it('does not claim that an answer was not sent when nobody knows', async () => {
    const { user } = open({}, ({ api }) => {
      api.answerInvitation.mockRejectedValueOnce(new ApiError(503, '/problems/unavailable'));
    });
    const c = await card();
    await user.click(button(c, t.accept));
    const alert = await c.findByRole('alert');
    expect(alert.textContent).toContain(t.maybeSent);
    expect(alert.textContent).not.toContain(t.notSent);
    expect(button(c, t.sendAgain)).toBeTruthy();
  });

  it('keeps the event edited elsewhere, and still lets answer or remove', async () => {
    open({ view: { existing: { ...HELD, state: 'edited' } } });
    const c = await card();
    expect(c.getByText(t.edited)).toBeTruthy();
    expect(buttons(c)).toEqual([t.accept, t.maybe, t.decline]);
  });

  it('offers no update of an edited event without an answer, but its removal', async () => {
    open({
      file: { answerAs: null },
      view: { invitedAs: null, existing: { ...HELD, state: 'edited' } },
    });
    const c = await card();
    expect(c.getByText(t.edited)).toBeTruthy();
    expect(buttons(c)).toEqual([]);
  });

  it('removes an edited event that was cancelled', async () => {
    open({ view: { method: 'cancel', existing: { ...HELD, state: 'edited' } } });
    expect(buttons(await card())).toEqual([t.remove]);
  });

  it('warns when the answer of a guest comes from someone else', async () => {
    open({
      view: {
        method: 'reply',
        guest: { name: 'Zoé', email: 'zoe@example.org', answer: 'declined' },
      },
    });
    expect(
      (await card()).getByText('Ce message vient de paul@example.org, pas de cette personne.'),
    ).toBeTruthy();
  });

  it('reads the other invitations of the exchange again after an action', async () => {
    const first = 'Première version';
    const { mail, user } = open(
      { view: { method: 'cancel', existing: { ...HELD, state: 'newer' } } },
      ({ messages }) => {
        const [m1, m2] = [messages.get('m1'), messages.get('m2')];
        if (m1 === undefined || m2 === undefined) throw new Error('m1');
        Object.assign(m1, { thread: 'x', seen: false });
        Object.assign(m2, { thread: 'x', seen: false });
        m2.invitation = {
          file: { ...FILE, ics: 'autre' },
          view: { ...VIEW, title: first, existing: { ...HELD } },
        };
      },
    );
    const other = await card(first);
    expect(other.getByText(t.heldUnanswered)).toBeTruthy();
    const invitation = mail.messages.get('m2')?.invitation;
    if (invitation?.view == null) throw new Error('m2');
    invitation.view.existing = null;
    await user.click(button(await card(), t.remove));
    await waitFor(() => {
      expect(other.queryByText(t.heldUnanswered)).toBeNull();
    });
  });

  it('sends no answer when the calendar refused, and reads the invitation again', async () => {
    const { mail, user } = open({}, ({ api }) => {
      api.applyInvitation.mockRejectedValueOnce(
        new ApiError(409, '/problems/invitation-not-applicable'),
      );
    });
    const c = await card();
    await user.click(button(c, t.accept));
    expect((await c.findByRole('alert')).textContent).toContain(
      fr.problems['invitation-not-applicable'],
    );
    expect(mail.api.answerInvitation).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mail.api.readInvitation).toHaveBeenCalledTimes(2);
    });
  });

  it('sends one answer for a double click', async () => {
    const { mail, user } = open();
    const c = await card();
    await user.dblClick(button(c, t.maybe));
    expect(await c.findByText(t.answered.tentative)).toBeTruthy();
    expect(mail.api.answerInvitation).toHaveBeenCalledTimes(1);
  });

  it('asks which calendar only when there are several, and only for a new event', async () => {
    const { mail, user } = open({}, ({ calendars }) => {
      calendars.push({ id: 'c2', name: 'Équipe', color: null, isDefault: false });
    });
    const c = await card();
    await user.selectOptions(await c.findByLabelText(t.calendar), 'Équipe');
    await user.click(button(c, t.accept));
    await c.findByText(t.held);
    expect(mail.api.applyInvitation).toHaveBeenCalledWith(expect.any(Blob), {
      answer: 'accepted',
      calendarId: 'c2',
    });
    expect(c.queryByLabelText(t.calendar)).toBeNull();
  });

  it('adds without an answer when the invitation was for someone else', async () => {
    const { mail, user } = open({ file: { answerAs: null }, view: { invitedAs: null } });
    const c = await card();
    expect(c.getByText(t.notInvited)).toBeTruthy();
    expect(buttons(c)).toEqual([t.add]);
    await user.click(button(c, t.add));
    expect(await c.findByText(t.held)).toBeTruthy();
    expect(mail.api.applyInvitation).toHaveBeenCalledWith(expect.any(Blob), {});
    expect(mail.api.answerInvitation).not.toHaveBeenCalled();
    expect(buttons(c)).toEqual([]);
    // Le bouton a disparu : le focus reste dans la carte.
    expect(document.activeElement?.textContent).toBe(VIEW.title);
  });

  it('tells a sender who is not the organizer', async () => {
    open({}, ({ messages }) => {
      const message = messages.get('m1');
      if (message) message.from = [{ name: 'Paul Martin', email: 'paul@pirate.test' }];
    });
    expect((await card()).getByText(/Ce message vient de/).textContent).toContain(
      'paul@pirate.test',
    );
  });

  it('proposes an update, and removes a cancelled event only on a click', async () => {
    const { mail, user } = open({
      view: { method: 'cancel', existing: { ...HELD, state: 'newer' } },
    });
    const c = await card();
    expect(c.getByText(t.cancelled)).toBeTruthy();
    expect(mail.api.applyInvitation).not.toHaveBeenCalled();
    await user.click(button(c, t.remove));
    expect(await c.findByText(t.cancelledAbsent)).toBeTruthy();
    expect(await screen.findByText(t.removed)).toBeTruthy();
    expect(mail.api.answerInvitation).not.toHaveBeenCalled();
  });

  it('says that a newer version waits for an answer', async () => {
    open({ view: { existing: { ...HELD, state: 'newer' } } });
    const c = await card();
    expect(c.getByText(t.updated)).toBeTruthy();
    expect(c.queryByText(t.held)).toBeNull();
    expect(buttons(c)).toEqual([t.accept, t.maybe, t.decline]);
  });

  it.each([
    ['mine', { mine: true }, t.mine],
    ['a single date', { single: true }, t.single],
    ['an older version', { existing: { ...HELD, state: 'outdated' } }, t.outdated],
    [
      'an organizer that the two readers name differently',
      { organizer: 'x@example.org' },
      t.ambiguous,
    ],
    ['another event', { existing: { ...HELD, state: 'other' } }, t.other],
    ['a cancellation of nothing', { method: 'cancel' }, t.cancelledAbsent],
    [
      'the answer of a guest',
      { method: 'reply', guest: { name: 'Zoé', email: 'zoe@example.org', answer: 'declined' } },
      '\u2068Zoé (zoe@example.org)\u2069 a refusé cette invitation.',
    ],
  ])('explains %s without any button', async (_, view, text) => {
    open({ view });
    const c = await card();
    expect(c.getByText(text)).toBeTruthy();
    expect(buttons(c)).toEqual([]);
    expect(c.queryByText(/Une réponse partira/)).toBeNull();
  });

  it('shows the text of the sender as text', async () => {
    open({ view: { title: '<img src=x onerror=alert(1)>', location: '<b>ici</b>' } });
    const c = await card('<img src=x onerror=alert(1)>');
    expect(c.getByText('<b>ici</b>')).toBeTruthy();
    expect(document.querySelector('section img')).toBeNull();
  });

  it('shows no card for a file that is no invitation, and can try again after a failure', async () => {
    const { mail } = open({ view: null });
    await waitFor(() => {
      expect(mail.api.readInvitation).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.queryByText(t.reading)).toBeNull();
    });
    expect(screen.queryByRole('region', { name: VIEW.title })).toBeNull();
  });

  it('can be read again after a failure', async () => {
    const { user } = open({}, ({ api }) => {
      api.getInvitation.mockRejectedValueOnce(new ApiError(503, '/problems/unavailable'));
    });
    await user.click(await screen.findByRole('button', { name: t.retry }));
    expect(await card()).toBeTruthy();
  });

  it('asks nothing for a message without a calendar file', async () => {
    const mail = fakeMail(1);
    renderApp({ path: '/mail/inbox/m1', api: mail.api });
    await screen.findByText('Texte de m1');
    expect(mail.api.getInvitation).not.toHaveBeenCalled();
  });
});
