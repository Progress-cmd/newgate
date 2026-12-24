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
        ...{ mailboxId: 'inbox', filter: 'unread' },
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
    const [menu] = pane().getAllByRole('button', { name: t.conversation.messageActions });
    await user.click(menu as HTMLElement);
    const reply = await screen.findByRole('menuitem', { name: t.actions.reply });
    expect(reply.getAttribute('href')).toBe('/mail/compose?reply=a1');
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
