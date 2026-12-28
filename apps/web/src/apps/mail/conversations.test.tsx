// Conversations (D-108) : une ligne par échange, l'échange ouvert, et des actions sur ses seuls messages montrés.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('64rem'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const LEA = { name: 'Léa Durand', email: 'lea@autre.test' };
const PAUL = { name: 'Paul Martin', email: 'paul@autre.test' };
const ME = { name: 'Alice Acme', email: 'alice@newgate.localhost' };
const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T10:00:00Z`;

/** Un échange de quatre messages, dont un envoi et un jeté, au-dessus de deux messages seuls. */
function terrasse() {
  const mail = fakeMail(0);
  const common = { thread: 'terrasse', subject: 'Terrasse' };
  mail.add({ ...common, id: 'a1', from: [PAUL], receivedAt: day(10) });
  mail.add({
    ...common,
    ...{ id: 'a2', from: [ME], to: [PAUL], mailboxIds: ['sent'], receivedAt: day(11) },
  });
  mail.add({ ...common, id: 'a3', from: [PAUL], mailboxIds: ['trash'], receivedAt: day(12) });
  mail.add({ ...common, id: 'a4', from: [LEA], receivedAt: day(13), seen: false });
  mail.add({ id: 'm1', receivedAt: day(9) });
  mail.add({ id: 'm2', receivedAt: day(8) });
  return mail;
}

function open(path = '/mail', mail = terrasse()) {
  const view = renderApp({ path, api: mail.api });
  return { mail, view, user: userEvent.setup() };
}
const list = () => screen.findByRole('list', { name: /^Messages de « / });
const row = async (name: RegExp) => within(await list()).findByRole('link', { name });
const pane = () => within(screen.getByRole('region', { name: t.message.pane }));
const lines = async () =>
  within(await pane().findByRole('list', { name: t.conversation.label }))
    .getAllByRole('button')
    .filter((b) => !b.hasAttribute('aria-haspopup') && b.hasAttribute('aria-expanded'));
const where = (mail: ReturnType<typeof fakeMail>, ...ids: string[]) =>
  ids.map((id) => mail.messages.get(id)?.mailboxIds.join('+'));

describe('mail: one row per exchange', () => {
  it('names the people, counts the messages and says it is unread', async () => {
    open();
    const link = await row(/Terrasse/);
    expect(link.textContent).toContain('Paul, moi, Léa');
    expect(link.textContent).toContain(t.list.messages_other.replace('{{count}}', '3'));
    expect(link.textContent).toContain(t.list.unread);
    expect(within(await list()).getAllByRole('link')).toHaveLength(3);
    // Un message seul se présente comme avant.
    expect((await row(/Sujet m1/)).textContent).toMatch(/^Bob Globex/);
    expect(await axeViolations()).toEqual([]);
  });

  it('shortens the names of people only, never an address nor a name that looks like one', async () => {
    const mail = fakeMail(0);
    const from = (name: string | null, email = 'x@autre.test') => [{ name, email }];
    const all = [
      from('La mairie', 'mairie@autre.test'),
      from('Service des eaux', 'eaux@autre.test'),
      from(null, 'seul@autre.test'),
      from('chef@acme.test Paul', 'faux@autre.test'),
    ];
    all.forEach((who, i) => {
      mail.add({ id: `n${String(i)}`, thread: 'n', from: who, receivedAt: day(i + 1) });
    });
    open('/mail', mail);
    expect((await row(/Sujet n3/)).textContent).toContain(
      'La mairie, Service des eaux, seul@autre.test, chef@acme.test Paul <faux@autre.test>',
    );
  });

  it('goes back to one row per message with the setting, kept in the browser', async () => {
    const { mail, user, view } = open();
    await row(/Terrasse/);
    await user.click(screen.getByRole('button', { name: t.list.view }));
    const item = await screen.findByRole('menuitemcheckbox', { name: t.list.grouped });
    expect(item.getAttribute('aria-checked')).toBe('true');
    await user.click(item);
    await waitFor(async () => {
      expect(within(await list()).getAllByRole('link')).toHaveLength(4);
    });
    expect(view.services.preferences.get('mail.grouped')).toBe('off');
    expect(mail.api.listMessages).toHaveBeenLastCalledWith({ mailboxId: 'inbox' });
    await user.click((await list()).querySelectorAll('a')[0] as HTMLElement);
    expect(await pane().findByText('Texte de a4')).toBeTruthy();
    expect(mail.api.getConversation).not.toHaveBeenCalled();
  });

  it('lists messages, not exchanges, under a filter and in a search', async () => {
    const { mail, user } = open();
    await row(/Terrasse/);
    await user.click(screen.getByRole('button', { name: t.filter.unread }));
    await waitFor(() => {
      expect(mail.api.listMessages).toHaveBeenLastCalledWith({
        ...{ mailboxId: 'inbox', filters: ['unread'] },
      });
    });
    await user.type(screen.getByRole('searchbox', { name: t.search.label }), 'Terrasse');
    const results = await screen.findByRole('list', { name: t.list.results });
    await waitFor(() => {
      expect(within(results).getAllByRole('link')).toHaveLength(3);
    });
  });
});

describe('mail: an opened exchange', () => {
  it('unfolds the last message and the unread ones, and loads nothing of the others', async () => {
    const { mail, user } = open();
    await user.click(await row(/Terrasse/));
    await screen.findByRole('heading', { level: 1, name: 'Terrasse' });
    expect(await pane().findByText('Texte de a4')).toBeTruthy();
    expect((await lines()).map((b) => b.getAttribute('aria-expanded'))).toEqual([
      'false',
      'false',
      'true',
    ]);
    expect(mail.api.getMessage.mock.calls.map(([id]) => id)).toEqual(['a4']);
    await waitFor(() => {
      expect(mail.messages.get('a4')?.seen).toBe(true);
    });
    expect((await row(/Terrasse/)).textContent).not.toContain(t.list.unread);

    const [first] = await lines();
    await user.click(first as HTMLElement);
    expect(await pane().findByText('Texte de a1')).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
    await user.click(first as HTMLElement);
    expect(pane().queryByText('Texte de a1')).toBeNull();
  });

  it('unfolds five unread messages at most, and marks only those as read', async () => {
    const mail = fakeMail(0);
    for (let i = 1; i <= 9; i++) {
      mail.add({ id: `u${String(i)}`, thread: 'u', receivedAt: day(i), seen: false });
    }
    const { user } = open('/mail', mail);
    await user.click(await row(/Sujet u9/));
    await pane().findByText('Texte de u9');
    await waitFor(() => {
      expect([...mail.messages.values()].filter((m) => !m.seen).map((m) => m.id)).toEqual([
        ...['u1', 'u2', 'u3', 'u4'],
      ]);
    });
    expect((await row(/Sujet u9/)).textContent).toContain(t.list.unread);
  });

  it('keeps the sender of each message, and warns about an unverified one even folded', async () => {
    const mail = terrasse();
    const fake = { name: 'Paul', email: 'paul@faux.test' };
    mail.add({ id: 'a2b', thread: 'terrasse', from: [fake], receivedAt: day(11) });
    const { user } = open('/mail', mail);
    await user.click(await row(/Terrasse/));
    await pane().findByText('Texte de a4');
    const warned = (await lines()).filter((b) => b.textContent.includes(t.conversation.unverified));
    expect(warned).toHaveLength(1);
  });

  it('shows the older messages of a long exchange on demand', async () => {
    const mail = fakeMail(0);
    for (let i = 0; i < 130; i++) {
      const receivedAt = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
      mail.add({
        id: `l${String(i)}`,
        thread: 'long',
        receivedAt,
        preview: `Aperçu l${String(i)}`,
      });
    }
    const { user } = open('/mail', mail);
    await user.click(await row(/Sujet l129/));
    await pane().findByText('Texte de l129');
    expect(await lines()).toHaveLength(100);
    await user.click(pane().getByRole('button', { name: t.conversation.older }));
    await waitFor(async () => {
      expect(await lines()).toHaveLength(130);
    });
    expect(pane().queryByRole('button', { name: t.conversation.older })).toBeNull();
    // Le bouton a disparu : le focus va au premier message ajouté.
    expect(document.activeElement).toBe((await lines())[0]);
  });

  it('answers the last message, or the one chosen', async () => {
    const { user } = open();
    await user.click(await row(/Terrasse/));
    await pane().findByText('Texte de a4');
    const actions = within(pane().getByRole('group', { name: t.conversation.actions }));
    expect(actions.getByRole('link', { name: t.actions.reply }).getAttribute('href')).toBe(
      '/mail/compose?reply=a4',
    );
    await user.click((await lines())[0] as HTMLElement);
    await pane().findByText('Texte de a1');
    await user.click(
      pane().getByRole('button', { name: 'Répondre au message de Paul Martin ou le transférer' }),
    );
    const reply = await screen.findByRole('menuitem', { name: t.actions.reply });
    expect(reply.getAttribute('href')).toBe('/mail/compose?reply=a1');
  });
});

describe('mail: what the review found', () => {
  it('never shows as « me » a stranger who takes that name', async () => {
    const mail = fakeMail(0);
    // Le dernier « о » est cyrillique.
    const strangers = ['moi', 'moi Dupont', ' Moi.', 'm\u043Ei', 'me'];
    strangers.forEach((name, i) => {
      const from = [{ name, email: `pirate${String(i)}@evil.test` }];
      mail.add({ id: `p${String(i)}`, thread: 'p', from, receivedAt: day(i + 1) });
    });
    const { user } = open('/mail', mail);
    const link = await row(/Sujet p4/);
    expect(link.textContent).toContain('moi <pirate0@evil.test>, moi Dupont, ');
    for (const n of [2, 3, 4]) expect(link.textContent).toContain(`<pirate${String(n)}@evil.test>`);
    await user.click(link);
    await pane().findByText('Texte de p4');
    expect((await lines())[0]?.textContent).toContain('<pirate0@evil.test>');
  });

  it.each(['trash', 'junk', 'drafts'])(
    'opens a message of %s alone, even when the loaded list does not hold it',
    async (folder) => {
      const mail = terrasse();
      mail.add({
        ...{ id: 'x1', thread: 'terrasse', mailboxIds: [folder], receivedAt: day(1) },
        draft: folder === 'drafts',
      });
      const real = mail.api.listMessages.getMockImplementation();
      mail.api.listMessages.mockImplementation(async (options) => {
        const page = await real?.(options);
        return { items: page?.items.filter((m) => m.id !== 'x1') ?? [], next: null };
      });
      open(`/mail/${folder}/x1`, mail);
      await screen.findByRole('region', { name: t.message.pane });
      expect(await pane().findByText('Texte de x1')).toBeTruthy();
      expect(mail.api.getConversation).not.toHaveBeenCalled();
      expect(mail.messages.get('a4')?.seen).toBe(false);
    },
  );

  it('keeps reading a lone message when an answer arrives, without taking the focus', async () => {
    const mail = terrasse();
    const real = mail.api.listMessages.getMockImplementation();
    mail.api.listMessages.mockImplementation(async (options) => {
      const page = await real?.(options);
      return { items: page?.items.filter((m) => m.id !== 'm2') ?? [], next: null };
    });
    Object.assign(mail.messages.get('m2') ?? {}, { thread: 'seul' });
    const { user } = open('/mail/inbox/m2', mail);
    await screen.findByRole('region', { name: t.message.pane });
    const text = await pane().findByText('Texte de m2');
    mail.add({ id: 'm3', thread: 'seul', receivedAt: day(20) });
    const refresh = screen.getByRole('button', { name: t.refresh });
    await user.click(refresh);
    await waitFor(() => {
      expect(mail.api.getConversation.mock.calls.length).toBeGreaterThan(1);
    });
    await row(/Sujet m3/);
    expect(text.isConnected).toBe(true);
    expect(document.activeElement).toBe(refresh);
  });

  it('adds folded, and unread, a message that arrives while reading', async () => {
    const { mail, user } = open();
    await user.click(await row(/Terrasse/));
    await pane().findByText('Texte de a4');
    mail.add({ id: 'a5', thread: 'terrasse', receivedAt: day(14), seen: false });
    await user.click(screen.getByRole('button', { name: t.refresh }));
    await waitFor(async () => {
      expect(await lines()).toHaveLength(4);
    });
    expect((await lines()).at(-1)?.getAttribute('aria-expanded')).toBe('false');
    expect(mail.messages.get('a5')?.seen).toBe(false);
  });

  it('shows a draft filed in the folder, since an action would take it', async () => {
    const mail = terrasse();
    mail.add({ id: 'a4d', thread: 'terrasse', draft: true, receivedAt: day(15) });
    const { user } = open('/mail', mail);
    const link = await row(/Sujet a4d/);
    expect(link.textContent).toContain('4 messages');
    await user.click(link);
    await pane().findByText('Texte de a4d');
    expect(await lines()).toHaveLength(4);
    // On répond au dernier message, pas au brouillon, qui se reprend.
    const actions = within(pane().getByRole('group', { name: t.conversation.actions }));
    expect(actions.getByRole('link', { name: t.actions.reply }).getAttribute('href')).toBe(
      '/mail/compose?reply=a4',
    );
    expect(pane().getByRole('link', { name: t.actions.edit }).getAttribute('href')).toBe(
      '/mail/compose?draft=a4d',
    );
  });

  it('warns inside an unfolded message, and says which one is followed', async () => {
    const mail = terrasse();
    const from = [{ name: 'Paul', email: 'paul@faux.test' }];
    mail.add({ id: 'a5', thread: 'terrasse', from, receivedAt: day(14), flagged: true });
    const { user } = open('/mail', mail);
    await user.click(await row(/Sujet a5/));
    const alert = await pane().findByRole('alert');
    expect(alert.textContent).toContain('paul@faux.test');
    expect((await lines()).at(-1)?.textContent).toContain(t.list.followed);
  });
});

describe('mail: acting on an exchange', () => {
  it('archives its messages of the folder, not what was sent, and undoes it', async () => {
    const { mail, user } = open();
    await user.click(await row(/Terrasse/));
    await pane().findByText('Texte de a4');
    const actions = within(pane().getByRole('group', { name: t.conversation.actions }));
    await user.click(actions.getByRole('button', { name: t.actions.archive }));
    await waitFor(() => {
      expect(where(mail, 'a1', 'a2', 'a3', 'a4')).toEqual(['archive', 'sent', 'trash', 'archive']);
    });
    // La ligne suivante s'ouvre à sa place.
    await screen.findByRole('heading', { level: 1, name: 'Sujet m1' });
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(where(mail, 'a1', 'a4')).toEqual(['inbox', 'inbox']);
    });
  });

  it('leaves alone a message that arrived since', async () => {
    const { mail, user } = open();
    await user.click(await screen.findByRole('checkbox', { name: /Terrasse/ }));
    mail.add({ id: 'a5', thread: 'terrasse', subject: 'Terrasse', receivedAt: day(14) });
    await user.click(screen.getByRole('button', { name: t.actions.delete }));
    await waitFor(() => {
      expect(where(mail, 'a1', 'a2', 'a4', 'a5')).toEqual(['trash', 'sent', 'trash', 'inbox']);
    });
  });

  it('marks the whole exchange as read, but only its last message as unread or followed', async () => {
    const { mail, user } = open();
    const unread = () =>
      ['a1', 'a2', 'a4'].filter((id) => mail.messages.get(id)?.seen === false).join();
    const followed = () => ['a1', 'a2', 'a4'].filter((id) => mail.messages.get(id)?.flagged).join();
    Object.assign(mail.messages.get('a1') ?? {}, { seen: false });
    await user.click(await screen.findByRole('checkbox', { name: /Terrasse/ }));
    await user.click(screen.getByRole('button', { name: t.actions.read }));
    await waitFor(() => {
      expect(unread()).toBe('');
    });
    await user.click(await screen.findByRole('button', { name: t.actions.unread }));
    await waitFor(() => {
      expect(unread()).toBe('a4');
    });
    const star = screen.getByRole('button', { name: 'Suivre « Terrasse »' });
    await user.click(star);
    await waitFor(() => {
      expect(followed()).toBe('a4');
    });
    expect(star.getAttribute('aria-pressed')).toBe('true');
    await user.click(star);
    await waitFor(() => {
      expect(followed()).toBe('');
    });
  });
});
