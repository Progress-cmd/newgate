// Filtres de la recherche de Mail (D-130).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { live } from '../drive/fake-drive.ts';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail;
const f = { ...fr.common.filters, ...t.filters };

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

const CHLOE = { name: 'Chloé Martin', email: 'chloe@asso.test' };
const LIST = { name: /^(Messages|Résultats)/ };
const shown = () =>
  within(screen.getByRole('list', LIST))
    .getAllByRole('link')
    .map((l) => /Sujet ([a-z]\d+)/.exec(l.textContent)?.[1]);
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const opener = () => screen.getByRole('button', { name: /^Filtres/ });
const chosen = () => screen.getByRole('group', { name: f.active });
const quick = () => within(screen.getByRole('group', { name: t.filter.label }));
const field = () => screen.getByRole<HTMLInputElement>('searchbox', { name: t.search.label });

async function open(path = '/mail') {
  const mail = fakeMail(1);
  mail.add({ id: 'a1', from: [CHLOE], mailboxIds: ['pro'], seen: false, hasAttachment: true });
  mail.add({ id: 'a2', from: [CHLOE], mailboxIds: ['inbox'], seen: false });
  mail.add({ id: 'a3', to: [CHLOE], mailboxIds: ['archive'], receivedAt: '2020-05-04T10:00:00Z' });
  mail.add({ id: 'a4', from: [CHLOE], mailboxIds: ['trash'] });
  renderApp({ path, api: mail.api });
  await screen.findByRole('list', LIST);
  return { mail, user: userEvent.setup() };
}
async function dialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(opener());
  return within(await screen.findByRole('dialog', { name: f.title }));
}
const results = async (...ids: string[]) => {
  await waitFor(() => {
    expect(shown()).toEqual(ids);
  });
};

describe('mail: search filters (D-130)', () => {
  it('filters without a word, says what is chosen, and removes one or all', async () => {
    const { user, mail } = await open('/mail/pro');
    const form = await dialog(user);
    expect(await axeViolations()).toEqual([]);
    await user.type(form.getByLabelText(f.sender), ' Chloé ');
    await user.click(form.getByRole('checkbox', { name: t.filter.unread }));
    await user.click(form.getByRole('checkbox', { name: t.filter.attachment }));
    await user.click(form.getByRole('button', { name: f.apply }));
    await title(t.search.title);
    await results('a1');
    expect(mail.api.listMessages).toHaveBeenLastCalledWith({
      ...{ from: 'Chloé', filters: ['unread', 'attachment'] },
    });
    // Rien de ce qui est cherché ne passe par l'adresse.
    expect(screen.getByRole('link', { name: /Sujet a1/ }).getAttribute('href')).toBe(
      '/mail/search/a1',
    );
    expect(opener().getAttribute('aria-label')).toBe('Filtres, 3 choisis');
    expect(screen.queryByRole('group', { name: t.filter.label })).toBeNull();
    expect(await axeViolations()).toEqual([]);

    await user.click(
      within(chosen()).getByRole('button', { name: `Retirer le filtre : ${t.filter.attachment}` }),
    );
    await results('a1', 'a2');
    expect(chosen().contains(document.activeElement)).toBe(true);
    await user.click(within(chosen()).getByRole('button', { name: f.clear }));
    await title('Projets');
    expect(document.activeElement).toBe(opener());
  });

  it('keeps the filters when the word changes or goes, and the word when they go', async () => {
    const { user, mail } = await open();
    const form = await dialog(user);
    await user.type(form.getByLabelText(f.sender), 'Chloé');
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('a1', 'a2');
    await user.type(field(), 'a2');
    await title('Résultats pour « a2 »');
    await results('a2');
    expect(mail.api.listMessages).toHaveBeenLastCalledWith({ q: 'a2', from: 'Chloé' });
    await user.clear(field());
    await title(t.search.title);
    await results('a1', 'a2');
    await user.type(field(), 'zzz');
    expect((await screen.findAllByText(t.search.nonePeople)).length).toBeGreaterThan(0);
    // Le conseil est dit comme il est écrit.
    await waitFor(() => {
      expect(live()).toBe(t.search.nonePeople);
    });
    await user.click(within(chosen()).getByRole('button', { name: f.clear }));
    await title('Résultats pour « zzz »');
    expect(await screen.findByText(t.search.none)).toBeTruthy();
    await user.clear(field());
    await title('Boîte de réception');
  });

  it('searches in one folder, the trash included, and acts as in that folder', async () => {
    const { user, mail } = await open();
    const form = await dialog(user);
    await user.selectOptions(form.getByLabelText(f.within), 'Corbeille');
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('a4');
    expect(mail.api.listMessages).toHaveBeenLastCalledWith({ mailboxId: 'trash' });
    expect(within(chosen()).getByText('Dans « Corbeille »')).toBeTruthy();
    expect(screen.queryByText(t.search.scope)).toBeNull();
    // Vider se fait depuis le dossier, pas depuis ce qu'une recherche en montre.
    expect(screen.queryByRole('button', { name: t.list.emptyTrash })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: /Sujet a4/ }));
    await user.click(screen.getByRole('button', { name: t.actions.deleteForever }));
    expect(await screen.findByRole('dialog', { name: t.actions.confirmDelete })).toBeTruthy();
  });

  it('finds what was sent to someone, and a period', async () => {
    const { user, mail } = await open();
    const form = await dialog(user);
    await user.type(form.getByLabelText(f.recipient), 'chloe@asso.test');
    await user.selectOptions(form.getByLabelText(f.received), f.dates);
    await user.click(form.getByRole('button', { name: f.apply }));
    expect((await form.findByRole('alert')).textContent).toBe(f.noDate);
    expect(document.activeElement).toBe(form.getByLabelText(f.from));
    await user.type(form.getByLabelText(f.from), '2020-05-01');
    await user.type(form.getByLabelText(f.to), '2020-05-31');
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('a3');
    expect(mail.api.listMessages).toHaveBeenLastCalledWith({
      to: 'chloe@asso.test',
      since: new Date(2020, 4, 1).toISOString(),
      before: new Date(2020, 5, 1).toISOString(),
    });
    expect(within(chosen()).getByText('Du 1 mai 2020 au 31 mai 2020')).toBeTruthy();
  });

  it('proposes the contacts, and searches the exact address', async () => {
    const { user, mail } = await open();
    const email = 'zoe@autre.test';
    mail.contacts.push({
      ...{
        id: 'c1',
        addressBookId: 'b1',
        phones: [],
        addresses: [],
        websites: [],
        groups: [],
        name: { full: 'Zoé Martin' },
      },
      emails: [{ value: email, type: 'home' }],
    });
    const form = await dialog(user);
    const sender = form.getByRole<HTMLInputElement>('combobox', { name: f.sender });
    await user.type(sender, 'mart');
    await user.click(await form.findByRole('option', { name: new RegExp(email) }));
    expect(sender.value).toBe(email);
    await user.click(form.getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(mail.api.listMessages).toHaveBeenLastCalledWith({ from: email });
    });
  });

  it('files a message out of the folder that is searched, not out of another', async () => {
    const { user, mail } = await open();
    mail.add({ id: 'd1', mailboxIds: ['inbox', 'pro'], flagged: true });
    const form = await dialog(user);
    await user.selectOptions(form.getByLabelText(f.within), 'Projets');
    await user.click(form.getByRole('checkbox', { name: t.filter.flagged }));
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('d1');
    await user.click(screen.getByRole('checkbox', { name: /Sujet d1/ }));
    await user.click(screen.getByRole('button', { name: t.actions.archive }));
    await waitFor(() => {
      expect(mail.api.updateMessage).toHaveBeenCalledWith('d1', {
        ...{ mailboxId: 'archive', from: 'pro' },
      });
    });
    expect(await screen.findByText(t.search.none)).toBeTruthy();
  });

  it('keeps the focus among the filters when one goes while a message is open', async () => {
    const { user } = await open();
    const form = await dialog(user);
    await user.type(form.getByLabelText(f.sender), 'Chloé');
    await user.click(form.getByRole('checkbox', { name: t.filter.unread }));
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('a1', 'a2');
    await user.click(screen.getByRole('link', { name: /Sujet a1/ }));
    await title('Sujet a1');
    await user.click(
      within(chosen()).getByRole('button', { name: `Retirer le filtre : ${t.filter.unread}` }),
    );
    await title(t.search.title);
    expect(chosen().contains(document.activeElement)).toBe(true);
  });

  it('drops what a paste brings along', async () => {
    const { user, mail } = await open();
    const form = await dialog(user);
    await user.click(form.getByLabelText(f.sender));
    await user.paste('Chloé\tMartin\u0007');
    await user.click(form.getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(mail.api.listMessages).toHaveBeenLastCalledWith({ from: 'Chloé Martin' });
    });
  });

  it('says that a folder is chosen, even once it is gone', async () => {
    const { user, mail } = await open();
    let form = await dialog(user);
    await user.selectOptions(form.getByLabelText(f.within), 'Projets');
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('a1');
    mail.boxes.splice(
      mail.boxes.findIndex(({ id }) => id === 'pro'),
      1,
    );
    await user.click(screen.getByRole('button', { name: t.refresh }));
    await within(chosen()).findByText(f.oneFolder);
    form = await dialog(user);
    const select = form.getByLabelText<HTMLSelectElement>(f.within);
    expect(select.value).toBe('pro');
    await user.selectOptions(select, f.everywhere);
    await user.click(form.getByRole('checkbox', { name: t.filter.unread }));
    await user.click(form.getByRole('button', { name: f.apply }));
    await waitFor(() => {
      expect(mail.api.listMessages).toHaveBeenLastCalledWith({ filters: ['unread'] });
    });
  });

  it('adds up the quick filters of a folder, and hands them to the window', async () => {
    const { user, mail } = await open();
    await user.click(quick().getByRole('button', { name: t.filter.unread }));
    await user.click(quick().getByRole('button', { name: t.filter.attachment }));
    await waitFor(() => {
      expect(mail.api.listMessages).toHaveBeenLastCalledWith({
        ...{ mailboxId: 'inbox', filters: ['unread', 'attachment'] },
      });
    });
    expect(await screen.findByText(t.filter.none)).toBeTruthy();
    const pressed = () =>
      quick()
        .getAllByRole('button', { pressed: true })
        .map((b) => b.textContent);
    expect(pressed()).toEqual([t.filter.unread, t.filter.attachment]);
    const form = await dialog(user);
    expect(form.getByRole<HTMLInputElement>('checkbox', { name: t.filter.unread }).checked).toBe(
      true,
    );
    // Tout décocher dans la fenêtre rend le dossier entier.
    await user.click(form.getByRole('checkbox', { name: t.filter.unread }));
    await user.click(form.getByRole('checkbox', { name: t.filter.attachment }));
    await user.click(form.getByRole('button', { name: f.apply }));
    await results('m1', 'a2');
    expect(pressed()).toEqual([t.filter.all]);
    await user.click(quick().getByRole('button', { name: t.filter.unread }));
    await user.click(quick().getByRole('button', { name: t.filter.attachment }));
    await user.click(quick().getByRole('button', { name: t.filter.attachment }));
    await results('a2');
    await user.click(quick().getByRole('button', { name: t.filter.all }));
    expect(pressed()).toEqual([t.filter.all]);
    await results('m1', 'a2');
  });
});
