// L'expéditeur d'un message et le carnet (D-136) : l'ajouter, ou ouvrir sa fiche.
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ApiError, type Contact, type NewContact } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';
import { senderName } from './sender-contact.tsx';

const t = fr.mail.sender;
const LEA = { name: 'Léa Durand', email: 'Lea@autre.test' };

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

const card = (over: Partial<Contact> = {}): Contact => ({
  id: 'c1',
  addressBookId: 'b1',
  name: { full: 'Léa Durand' },
  emails: [{ type: 'home', value: 'lea@autre.test' }],
  phones: [],
  addresses: [],
  websites: [],
  groups: [],
  ...over,
});

function open(over: Parameters<ReturnType<typeof fakeMail>['add']>[0], known: Contact[] = []) {
  const mail = fakeMail(0);
  mail.contacts.push(...known);
  mail.add({ from: [LEA], ...over });
  const createContact = vi.fn((input: NewContact) => {
    const saved = card({ emails: input.emails ?? [], name: { full: '', ...input.name } });
    mail.contacts.push(saved);
    return Promise.resolve(saved);
  });
  const [folder = 'inbox'] = over.mailboxIds ?? [];
  renderApp({ path: `/mail/${folder}/${over.id}`, api: { ...mail.api, createContact } });
  return { mail, createContact, user: userEvent.setup() };
}
const shown = () => screen.findByText(/^Texte de /);
const add = () => screen.queryByRole('button', { name: t.add });

describe('mail: the sender and the address book', () => {
  it('adds an unknown sender, name and address filled in, then links to the card', async () => {
    const { user, createContact } = open({ id: 's1' });
    await user.click(await screen.findByRole('button', { name: t.add }));
    const form = within(await screen.findByRole('dialog', { name: fr.contacts.form.createTitle }));
    expect(form.getByLabelText<HTMLInputElement>(fr.contacts.form.given).value).toBe('Léa');
    expect(await axeViolations()).toEqual([]);
    await user.click(form.getByRole('button', { name: fr.contacts.form.save }));
    const link = await screen.findByRole('link', { name: t.open });
    expect(createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: { given: 'Léa', family: 'Durand', full: 'Léa Durand' },
        emails: [{ type: 'other', value: 'Lea@autre.test' }],
      }),
    );
    expect(link.getAttribute('href')).toBe('/contacts/c1');
    await waitFor(() => {
      expect(document.activeElement).toBe(link);
    });
  });

  it('opens the card of a known sender, whatever the case of the address', async () => {
    open({ id: 's1' }, [card()]);
    expect((await screen.findByRole('link', { name: t.open })).getAttribute('href')).toBe(
      '/contacts/c1',
    );
    expect(add()).toBeNull();
  });

  it('is not fooled by a card that only mentions the address', async () => {
    open({ id: 's1' }, [card({ emails: [], note: 'lea@autre.test' })]);
    expect(await screen.findByRole('button', { name: t.add })).toBeTruthy();
  });

  it.each([
    ['an unverified sender', { from: [{ name: 'Léa', email: 'lea@faux.test' }] }],
    ['junk', { mailboxIds: ['junk'] }],
    ['a message of one’s own', { mailboxIds: ['sent'] }],
    ['a message without a sender', { from: [] }],
  ])('offers nothing for %s', async (_, over) => {
    const { mail } = open({ id: 's1', ...over }, [card()]);
    await shown();
    expect(add()).toBeNull();
    expect(screen.queryByRole('link', { name: t.open })).toBeNull();
    expect(mail.api.listContacts).not.toHaveBeenCalled();
  });

  it('stays silent when the address book cannot be read', async () => {
    const mail = fakeMail(1);
    const listContacts = vi.fn(() => Promise.reject(new ApiError(503, '/problems/unavailable')));
    renderApp({ path: '/mail/inbox/m1', api: { ...mail.api, listContacts } });
    await shown();
    await waitFor(() => {
      expect(listContacts).toHaveBeenCalled();
    });
    expect(add()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('senderName', () => {
  it.each([
    ['Léa Durand', { given: 'Léa', family: 'Durand' }],
    ['DURAND, Léa', { given: 'Léa', family: 'DURAND' }],
    ['Jean de La Tour', { given: 'Jean', family: 'de La Tour' }],
    ['Léa', { given: 'Léa', family: '' }],
    ['"Léa  Durand"', { given: 'Léa', family: 'Durand' }],
    ['lea@autre.test', { given: '', family: '' }],
    [null, { given: '', family: '' }],
  ])('%s', (name, expected) => {
    expect(senderName(name)).toEqual(expected);
  });
});
