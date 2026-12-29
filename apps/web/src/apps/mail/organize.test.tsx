// Lire, chercher et ranger ses messages : volets, sélection, annulation, clavier, dossiers.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { axeViolations, renderApp } from '../../test-support.tsx';
import { fakeMail } from './fake-mail.ts';

const t = fr.mail;
let wide = true;

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);
beforeEach(() => {
  wide = true;
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('64rem') && wide,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function open(path = '/mail', mail = fakeMail()) {
  const view = renderApp({ path, api: mail.api });
  return { mail, view, user: userEvent.setup() };
}
const LIST = { name: /^(Messages|Résultats)/ };
const rows = () => within(screen.getByRole('list', LIST));
const row = async (id: string) =>
  within(await screen.findByRole('list', LIST)).findByRole('link', {
    name: new RegExp(`Sujet ${id}(?!\\d)`),
  });
const shown = () =>
  rows()
    .getAllByRole('link')
    .map((l) => /Sujet ([a-z]\d+)/.exec(l.textContent)?.[1]);
const title = (name: string) => screen.findByRole('heading', { level: 1, name });
const bar = () => within(screen.getByRole('group', { name: fr.common.selection.toolbar }));
const box = (id: string) => screen.getByRole('checkbox', { name: `Sélectionner « Sujet ${id} »` });
const folders = () => within(screen.getByRole('navigation', { name: t.folders }));
const where = (mail: ReturnType<typeof fakeMail>, ...ids: string[]) =>
  ids.map((id) => mail.messages.get(id)?.mailboxIds.join('+'));

describe('mail: space used (D-119, D-120)', () => {
  const GB = 1_000_000_000;
  const open25 = (usedBytes: number) => {
    const mail = fakeMail();
    mail.api.getMailSpace.mockResolvedValue({ usedBytes, limitBytes: 25 * GB });
    return open('/mail', mail);
  };
  const plain = (text: string) => text.replace(/\s/g, ' ');
  const nearly = plain(t.space.nearly.replace('{{used}}', '23 Go').replace('{{limit}}', '25 Go'));
  const banner = (text: string) => (_: string, node: Element | null) =>
    node?.tagName === 'P' && plain(node.textContent) === text;

  it('shows how much the mail, the calendar and the contacts take, out of how much', async () => {
    open('/mail');
    const meter = await screen.findByRole('meter', { name: t.space.label });
    expect(plain(meter.getAttribute('aria-valuetext') ?? '')).toBe('1,3 Go sur 25 Go');
    expect(screen.queryByRole('link', { name: t.space.trash })).toBeNull();
  });

  it('warns from 90 % on, with the way to make room', async () => {
    open25(23 * GB);
    expect(await screen.findByText(banner(nearly))).toBeTruthy();
    expect(screen.getByRole('link', { name: t.space.trash }).getAttribute('href')).toBe(
      '/mail/trash',
    );
    expect(await axeViolations()).toEqual([]);
  });

  it('says nothing yet under 90 %', async () => {
    open25(22 * GB);
    await screen.findByRole('meter', { name: t.space.label });
    expect(screen.queryByRole('link', { name: t.space.trash })).toBeNull();
  });

  it('takes the warning away by itself once there is room', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { mail } = open25(23 * GB);
      await screen.findByText(banner(nearly));
      mail.api.getMailSpace.mockResolvedValue({ usedBytes: GB, limitBytes: 25 * GB });
      await vi.advanceTimersByTimeAsync(21_000);
      await waitFor(() => {
        expect(screen.queryByText(banner(nearly))).toBeNull();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what a full mailbox means for new messages', async () => {
    open25(24.9 * GB);
    expect(await screen.findByText(t.space.full)).toBeTruthy();
    expect(screen.getByText(t.space.none)).toBeTruthy();
    expect(screen.queryByText(t.space.low)).toBeNull();
  });

  it('says nothing when the server cannot tell', async () => {
    const mail = fakeMail();
    mail.api.getMailSpace.mockRejectedValue(new ApiError(503, '/problems/unavailable'));
    open('/mail', mail);
    await title('Boîte de réception');
    await waitFor(() => {
      expect(mail.api.getMailSpace).toHaveBeenCalled();
    });
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('mail: folders that empty themselves', () => {
  it('says so in the trash and the junk, nowhere else', async () => {
    const { user } = open('/mail');
    await title('Boîte de réception');
    expect(screen.queryByText(t.list.purged)).toBeNull();
    for (const name of [t.roles.trash, t.roles.junk]) {
      await user.click(folders().getByRole('link', { name }));
      await title(name);
      expect(screen.getByText(t.list.purged)).toBeTruthy();
    }
  });
});

describe('mail: two panes', () => {
  it('keeps the list and its selection beside the opened message, and marks its row', async () => {
    const { user } = open();
    await user.click(await screen.findByRole('checkbox', { name: /Sujet m3/ }));
    await user.click(await row('m1'));
    await title('Sujet m1');
    expect(screen.getByRole('heading', { level: 2, name: 'Boîte de réception' })).toBeTruthy();
    expect((await row('m1')).getAttribute('aria-current')).toBe('page');
    expect((box('m3') as HTMLInputElement).checked).toBe(true);
    expect(await axeViolations()).toEqual([]);
    // Fermer rend le focus à la ligne.
    await user.click(screen.getByRole('link', { name: 'Retour à « Boîte de réception »' }));
    await title('Boîte de réception');
    expect(document.activeElement).toBe(await row('m1'));
  });

  it('says there is nothing opened yet', async () => {
    open();
    expect(await screen.findByText(t.message.none)).toBeTruthy();
  });

  it('keeps an unread message in the filtered list once opened', async () => {
    const mail = fakeMail();
    for (const id of ['m2', 'm4']) mail.add({ id, seen: false });
    const { user } = open('/mail', mail);
    await user.click(await screen.findByRole('button', { name: t.filter.unread }));
    await waitFor(() => {
      expect(shown()).toHaveLength(2);
    });
    await user.click(await row('m2'));
    await title('Sujet m2');
    await waitFor(() => {
      expect(mail.messages.get('m2')?.seen).toBe(true);
    });
    expect(shown()).toHaveLength(2);
    expect((await row('m2')).textContent).not.toContain(t.list.unread);
  });
});

describe('mail: search', () => {
  it('searches everywhere, never in the address, and comes back to the folder', async () => {
    const mail = fakeMail();
    mail.add({ id: 'z1', mailboxIds: ['archive'], text: 'ardoise' });
    mail.add({ id: 'z2', mailboxIds: ['trash'], text: 'ardoise' });
    const { user } = open('/mail/pro', mail);
    await title('Projets');
    const field = screen.getByRole('searchbox', { name: t.search.label });
    await user.type(field, 'ardoise');
    await title('Résultats pour « ardoise »');
    await waitFor(() => {
      expect(shown()).toEqual(['z1']);
    });
    expect((await row('z1')).getAttribute('href')).toBe('/mail/search/z1');
    // Le message s'ouvre dans les résultats, qui restent.
    await user.click(await row('z1'));
    await title('Sujet z1');
    expect(shown()).toEqual(['z1']);
    await user.clear(field);
    await title('Projets');
  });

  it('ignores the answer of an older search', async () => {
    const mail = fakeMail();
    const answer = mail.api.listMessages.getMockImplementation();
    let release: () => void = () => undefined;
    mail.api.listMessages.mockImplementation(async (options) => {
      if (options.q === 'm1') await new Promise<void>((resolve) => (release = resolve));
      return answer?.(options) ?? { items: [], next: null };
    });
    const { user } = open('/mail', mail);
    const field = await screen.findByRole('searchbox');
    await user.type(field, 'm1');
    await title('Résultats pour « m1 »');
    await user.clear(field);
    await user.type(field, 'm2');
    await title('Résultats pour « m2 »');
    await row('m2');
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(shown()).toEqual(['m2']);
  });
});

describe('mail: acting on several messages', () => {
  it('archives a range, then undoes it', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m2'));
    await user.keyboard('{Shift>}');
    await user.click(box('m4'));
    await user.keyboard('{/Shift}');
    expect(bar().getByText('3 sélectionnés')).toBeTruthy();
    await user.click(bar().getByRole('button', { name: t.actions.archive }));
    await waitFor(() => {
      expect(shown()).toEqual(['m1', 'm5']);
    });
    expect(where(mail, 'm2', 'm3', 'm4')).toEqual(['archive', 'archive', 'archive']);
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(shown()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    });
  });

  it('puts each search result back in its own folder', async () => {
    const mail = fakeMail(1);
    mail.add({ id: 'z1', mailboxIds: ['pro'] });
    const { user } = open('/mail', mail);
    await user.type(await screen.findByRole('searchbox'), 'Sujet');
    await title('Résultats pour « Sujet »');
    await row('z1');
    await user.click(screen.getByRole('checkbox', { name: fr.mail.list.selectAll }));
    await user.click(bar().getByRole('button', { name: t.actions.delete }));
    await waitFor(() => {
      expect(where(mail, 'm1', 'z1')).toEqual(['trash', 'trash']);
    });
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(where(mail, 'm1', 'z1')).toEqual(['inbox', 'pro']);
    });
  });

  it('takes a message out of the folder looked at only, and says where else it is', async () => {
    const mail = fakeMail(1);
    mail.add({ id: 'z1', mailboxIds: ['inbox', 'pro'] });
    const { user } = open('/mail/inbox/z1', mail);
    await title('Sujet z1');
    const pane = within(screen.getByRole('region', { name: t.message.pane }));
    expect(pane.getByText('Dossiers').nextElementSibling?.textContent).toBe(
      'Boîte de réceptionProjets',
    );
    expect(await axeViolations()).toEqual([]);
    await user.keyboard('e');
    await waitFor(() => {
      expect(where(mail, 'z1')).toEqual(['pro+archive']);
    });
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(where(mail, 'z1')).toEqual(['inbox+pro']);
    });
    // La Corbeille le prend en entier, et l'annulation rend tous ses dossiers.
    await user.click(await screen.findByRole('checkbox', { name: 'Sélectionner « Sujet z1 »' }));
    await user.click(bar().getByRole('button', { name: t.actions.delete }));
    await waitFor(() => {
      expect(where(mail, 'z1')).toEqual(['trash']);
    });
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(where(mail, 'z1')).toEqual(['inbox+pro']);
    });
  });

  it('marks, follows and moves the selection', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m1'));
    await user.click(box('m2'));
    await user.click(bar().getByRole('button', { name: t.actions.unread }));
    await waitFor(() => {
      expect([mail.messages.get('m1')?.seen, mail.messages.get('m2')?.seen]).toEqual([
        false,
        false,
      ]);
    });
    await user.click(await bar().findByRole('button', { name: t.actions.read }));
    await user.click(bar().getByRole('button', { name: t.actions.follow }));
    await waitFor(() => {
      expect(mail.messages.get('m2')).toMatchObject({ seen: true, flagged: true });
    });
    await user.click(bar().getByRole('button', { name: t.actions.move }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Brouillons' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Projets' }));
    await waitFor(() => {
      expect(where(mail, 'm1', 'm2')).toEqual(['pro', 'pro']);
    });
  });

  it('says what could not be done and does the rest', async () => {
    const mail = fakeMail();
    const update = mail.api.updateMessage.getMockImplementation();
    mail.api.updateMessage.mockImplementation((id, changes) =>
      id === 'm2'
        ? Promise.reject(new ApiError(503, '/problems/unavailable'))
        : (update?.(id, changes) ?? Promise.resolve()),
    );
    const { user } = open('/mail', mail);
    await row('m1');
    await user.click(box('m1'));
    await user.click(box('m2'));
    await user.click(bar().getByRole('button', { name: t.actions.archive }));
    expect((await screen.findByRole('alert')).textContent).toContain('Sujet m2');
    expect(where(mail, 'm1', 'm2')).toEqual(['archive', 'inbox']);
  });

  it('destroys from the trash only once confirmed, without undo', async () => {
    const mail = fakeMail();
    for (const id of ['m1', 'm2']) mail.add({ id, mailboxIds: ['trash'] });
    const { user } = open('/mail/trash', mail);
    await row('m1');
    await user.keyboard('{Control>}a{/Control}');
    await user.keyboard('{Delete}');
    const dialog = await screen.findByRole('dialog');
    expect(mail.messages.size).toBe(5);
    await user.click(within(dialog).getByRole('button', { name: t.actions.deleteForever }));
    await waitFor(() => {
      expect(mail.messages.size).toBe(3);
    });
    expect(screen.queryByRole('button', { name: fr.common.undo.action })).toBeNull();
  });
});

describe('mail: acting on the opened message', () => {
  it('opens the next one after filing it, the previous one at the end', async () => {
    const { user, mail } = open('/mail/inbox/m4');
    await title('Sujet m4');
    await user.click(screen.getByRole('button', { name: t.actions.archive }));
    await title('Sujet m5');
    await user.click(screen.getByRole('button', { name: t.actions.delete }));
    await title('Sujet m3');
    expect(where(mail, 'm4', 'm5')).toEqual(['archive', 'trash']);
  });

  it('goes back to the list on a small screen', async () => {
    wide = false;
    const { user } = open('/mail/inbox/m2');
    await title('Sujet m2');
    await user.click(screen.getByRole('button', { name: t.actions.archive }));
    await title('Boîte de réception');
    expect(screen.queryByRole('heading', { name: 'Sujet m3' })).toBeNull();
  });

  it('follows from the row and from the message', async () => {
    const { user, mail } = open('/mail/inbox/m2');
    await title('Sujet m2');
    const star = await rows().findByRole('button', { name: 'Suivre « Sujet m2 »' });
    await user.click(star);
    await waitFor(() => {
      expect(star.getAttribute('aria-pressed')).toBe('true');
    });
    const own = screen.getByRole('button', { name: t.actions.follow });
    await waitFor(() => {
      expect(own.getAttribute('aria-pressed')).toBe('true');
    });
    await user.click(own);
    await waitFor(() => {
      expect(mail.messages.get('m2')?.flagged).toBe(false);
    });
  });
});

describe('mail: keyboard', () => {
  it('moves, files, follows and answers with one key, never while typing', async () => {
    const { user, mail, view } = open();
    await row('m1');
    await user.keyboard('j');
    expect(document.activeElement).toBe(await row('m1'));
    await user.keyboard('{Enter}');
    await title('Sujet m1');
    await user.keyboard('j');
    await title('Sujet m2');
    await user.keyboard('k');
    await title('Sujet m1');
    await user.keyboard('s');
    await waitFor(() => {
      expect(mail.messages.get('m1')?.flagged).toBe(true);
    });
    await user.keyboard('e');
    await title('Sujet m2');
    expect(where(mail, 'm1')).toEqual(['archive']);
    await user.type(screen.getByRole('searchbox'), 'e');
    expect(where(mail, 'm2')).toEqual(['inbox']);
    await user.clear(screen.getByRole('searchbox'));
    act(() => {
      view.services.preferences.set('shortcuts', 'off');
    });
    (document.activeElement as HTMLElement).blur();
    await user.keyboard('e');
    expect(where(mail, 'm2')).toEqual(['inbox']);
  });

  it('closes the message with Escape', async () => {
    const { user } = open('/mail/inbox/m2');
    await title('Sujet m2');
    await user.keyboard('{Escape}');
    await title('Boîte de réception');
  });
});

describe('mail: folders of the user', () => {
  it('creates, renames and deletes a folder', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(screen.getByRole('button', { name: t.folder.new }));
    await user.type(await screen.findByLabelText(fr.common.dialog.name), 'Factures{Enter}');
    await folders().findByRole('link', { name: 'Factures' });
    await user.click(screen.getByRole('button', { name: 'Actions pour « Factures »' }));
    await user.click(await screen.findByRole('menuitem', { name: t.folder.rename }));
    const field = await screen.findByLabelText<HTMLInputElement>(fr.common.dialog.name);
    expect(field.value).toBe('Factures');
    await user.clear(field);
    await user.type(field, 'Reçus{Enter}');
    await folders().findByRole('link', { name: 'Reçus' });
    await user.click(screen.getByRole('button', { name: 'Actions pour « Reçus »' }));
    await user.click(await screen.findByRole('menuitem', { name: t.folder.delete }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: t.folder.delete }),
    );
    await waitFor(() => {
      expect(folders().queryByRole('link', { name: 'Reçus' })).toBeNull();
    });
    expect(mail.boxes).toHaveLength(7);
    // Les dossiers standards n'ont pas de menu.
    expect(screen.queryByRole('button', { name: 'Actions pour « Archives »' })).toBeNull();
  });

  it('stays open in the drawer of a small screen while its menu and dialogs are used', async () => {
    const { user } = open();
    await row('m1');
    const toggle = screen.getByRole('button', { name: t.folders });
    const isOpen = () => toggle.getAttribute('aria-expanded') === 'true';
    await user.click(toggle);
    const menu = screen.getByRole('button', { name: 'Actions pour « Projets »' });
    // Le menu et le dialogue s'affichent hors du tiroir : il ne se ferme pas pour autant.
    await user.click(menu);
    await screen.findByRole('menuitem', { name: t.folder.delete });
    expect(isOpen()).toBe(true);
    await user.keyboard('{Escape}');
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(menu);
    await user.click(menu);
    await user.click(await screen.findByRole('menuitem', { name: t.folder.delete }));
    const dialog = await screen.findByRole('dialog');
    expect(isOpen()).toBe(true);
    // Échap ferme le dialogue seul (jsdom n'en fait rien), pas le tiroir avec lui.
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Annuler' }), { key: 'Escape' });
    expect(isOpen()).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    await user.keyboard('{Escape}');
    expect(isOpen()).toBe(false);
  });

  it('keeps a folder that still holds messages and says why', async () => {
    const mail = fakeMail(1);
    mail.add({ id: 'p1', mailboxIds: ['pro'] });
    const { user } = open('/mail', mail);
    await row('m1');
    await user.click(screen.getByRole('button', { name: 'Actions pour « Projets »' }));
    await user.click(await screen.findByRole('menuitem', { name: t.folder.delete }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: t.folder.delete }),
    );
    expect((await screen.findByRole('alert')).textContent).toContain(
      fr.problems['mailbox-not-empty'],
    );
    expect(folders().getByRole('link', { name: 'Projets' })).toBeTruthy();
  });

  it('files the dragged messages in the folder they are dropped on, never in the drafts', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m1'));
    await user.click(box('m2'));
    const data = {
      types: [] as string[],
      setData: vi.fn(),
      clearData: vi.fn(),
      setDragImage: vi.fn(),
      effectAllowed: '',
      dropEffect: '',
    };
    const drag = (type: 'dragStart' | 'dragOver' | 'drop', target: Element) => {
      fireEvent[type](target, { dataTransfer: data });
    };
    drag('dragStart', await row('m2'));
    expect(JSON.stringify(data.setData.mock.calls)).not.toContain('Sujet');
    const drafts = folders().getByRole('link', { name: 'Brouillons' });
    drag('dragOver', drafts);
    drag('drop', drafts);
    expect(where(mail, 'm1')).toEqual(['inbox']);
    drag('dragStart', await row('m2'));
    const projects = folders().getByRole('link', { name: 'Projets' });
    drag('dragOver', projects);
    drag('drop', projects);
    await waitFor(() => {
      expect(where(mail, 'm1', 'm2')).toEqual(['pro', 'pro']);
    });
  });
});

describe('mail: recipients from the contacts', () => {
  const contact = (name: string, ...emails: string[]) => ({
    id: name,
    addressBookId: 'b1',
    phones: [],
    addresses: [],
    websites: [],
    groups: [],
    name: { full: name },
    emails: emails.map((value) => ({ value, type: 'home' as const })),
  });

  it('proposes contacts, chosen with the keyboard, after the ones already there', async () => {
    const mail = fakeMail();
    mail.contacts.push(
      contact('Zoé Martin', 'zoe@autre.test', 'zoe@travail.test'),
      contact('Sans adresse Martin'),
    );
    const { user } = open('/mail/compose', mail);
    const to = await screen.findByRole<HTMLInputElement>('combobox', { name: 'À' });
    await user.type(to, 'bob@autre.test, mart');
    const list = await screen.findByRole('listbox');
    expect(within(list).getAllByRole('option')).toHaveLength(2);
    expect(await axeViolations()).toEqual([]);
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(to.value).toBe('bob@autre.test, Zoé Martin <zoe@travail.test>, ');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(to, 'zoe');
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    // Une adresse entière n'a besoin de personne.
    await user.type(to, '@autre.test');
    expect(mail.api.listContacts).not.toHaveBeenCalledWith(
      expect.objectContaining({ query: 'zoe@autre.test' }),
    );
  });

  it('stays usable when the contacts do not answer', async () => {
    const mail = fakeMail();
    mail.api.listContacts.mockRejectedValue(new ApiError(503, '/problems/unavailable'));
    const { user } = open('/mail/compose', mail);
    const to = await screen.findByRole<HTMLInputElement>('combobox', { name: 'À' });
    await user.type(to, 'marie@autre.test');
    expect(to.value).toBe('marie@autre.test');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('mail: focus and target of the keys', () => {
  const inbox = 'Boîte de réception';

  it('leaves the search field alone while the opened message closes', async () => {
    const { user } = open('/mail/inbox/m1');
    await title('Sujet m1');
    const field = screen.getByRole('searchbox');
    await user.type(field, 'Suj');
    await title('Résultats pour « Suj »');
    expect(document.activeElement).toBe(field);
    await user.keyboard('et');
    await title('Résultats pour « Sujet »');
    await user.clear(field);
    await title(inbox);
    expect(document.activeElement).toBe(field);
  });

  it('acts on the message being read, not on a selection that is out of sight', async () => {
    wide = false;
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m2'));
    await user.click(box('m3'));
    await user.click(await row('m1'));
    await title('Sujet m1');
    // Rien de caché n'est sélectionné par Ctrl+A, ni ne retient Échap.
    await user.keyboard('{Control>}a{/Control}e');
    await waitFor(() => {
      expect(where(mail, 'm1', 'm2', 'm3', 'm4')).toEqual(['archive', 'inbox', 'inbox', 'inbox']);
    });
    await title(inbox);
    await user.click(await row('m4'));
    await title('Sujet m4');
    await user.keyboard('{Escape}');
    await title(inbox);
  });

  it('gives the focus to what follows once the messages are gone', async () => {
    const { user } = open();
    await row('m1');
    await user.click(box('m2'));
    await user.click(box('m3'));
    await user.click(bar().getByRole('button', { name: t.actions.archive }));
    await waitFor(() => {
      expect(shown()).toEqual(['m1', 'm4', 'm5']);
    });
    expect(document.activeElement).toBe(await row('m4'));
    // Défaire retire le bandeau : le focus va au titre.
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(shown()).toHaveLength(5);
    });
    expect(document.activeElement).toBe(await title(inbox));
    // Par le dialogue, puis au clavier depuis une case.
    await user.click(box('m1'));
    await user.click(bar().getByRole('button', { name: t.actions.move }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Projets' }),
    );
    await waitFor(() => {
      expect(shown()).toEqual(['m2', 'm3', 'm4', 'm5']);
    });
    expect(document.activeElement).toBe(await row('m2'));
    await user.click(box('m5'));
    await user.keyboard('{Delete}');
    await waitFor(() => {
      expect(shown()).toEqual(['m2', 'm3', 'm4']);
    });
    expect(document.activeElement).toBe(await row('m4'));
  });

  it('keeps the focus on a button that becomes its opposite, or that waits', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m1'));
    await user.click(bar().getByRole('button', { name: t.actions.unread }));
    expect(document.activeElement).toBe(await bar().findByRole('button', { name: t.actions.read }));
    await user.click(await row('m2'));
    await title('Sujet m2');
    const star = screen.getByRole('button', { name: t.actions.follow, pressed: false });
    await user.click(star);
    await waitFor(() => {
      expect(mail.messages.get('m2')?.flagged).toBe(true);
    });
    expect(document.activeElement).toBe(star);
  });

  it('shows the star as it is after an undo or a failure', async () => {
    const { user, mail } = open('/mail/inbox/m1');
    await title('Sujet m1');
    const star = () => screen.getByRole('button', { name: t.actions.follow });
    await user.keyboard('s');
    await screen.findByText('1 message suivi.', { ignore: '[aria-live]' });
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(star().getAttribute('aria-pressed')).toBe('false');
    });
    mail.api.updateMessage.mockRejectedValueOnce(new ApiError(503, '/problems/unavailable'));
    await user.keyboard('s');
    await screen.findByRole('alert');
    expect(star().getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the undo when a key has nothing to act on', async () => {
    const { user, mail } = open();
    await row('m1');
    await user.click(box('m1'));
    await user.keyboard('e');
    await screen.findByRole('button', { name: fr.common.undo.action });
    await user.keyboard('sue');
    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(where(mail, 'm1')).toEqual(['inbox']);
    });
  });

  it('leaves alone an archived message or a draft found by a search', async () => {
    const mail = fakeMail(1);
    mail.add({ id: 'z1', mailboxIds: ['archive'] });
    mail.add({ id: 'z2', mailboxIds: ['drafts'], draft: true });
    const { user } = open('/mail', mail);
    await user.type(await screen.findByRole('searchbox'), 'Sujet');
    await title('Résultats pour « Sujet »');
    await row('z1');
    await user.click(screen.getByRole('checkbox', { name: t.list.selectAll }));
    await user.keyboard('e');
    await waitFor(() => {
      expect(where(mail, 'm1', 'z1', 'z2')).toEqual(['archive', 'archive', 'drafts']);
    });
    expect(mail.api.updateMessage).toHaveBeenCalledTimes(1);
    await user.click(await row('z1'));
    await title('Sujet z1');
    await user.keyboard('e');
    expect(screen.getByRole('heading', { level: 1, name: 'Sujet z1' })).toBeTruthy();
  });

  it('removes a filed message at once, without waiting for the list', async () => {
    const mail = fakeMail(3);
    const { user } = open('/mail/inbox/m2', mail);
    await title('Sujet m2');
    // La relecture de la liste ne répond plus.
    mail.api.listMessages.mockImplementation(() => new Promise(() => undefined));
    await user.keyboard('e');
    await title('Sujet m3');
    await waitFor(() => {
      expect(shown()).toEqual(['m1', 'm3']);
    });
    await screen.findByRole('button', { name: fr.common.undo.action });
    await user.keyboard('e');
    await title('Sujet m1');
  });

  it('marks a message unread even before it was marked read', async () => {
    const mail = fakeMail(1);
    mail.add({ id: 'z1', seen: false });
    // Le marquage « lu » de l'ouverture n'a pas encore répondu.
    mail.api.updateMessage.mockImplementationOnce(() => new Promise(() => undefined));
    const { user } = open('/mail/inbox/z1', mail);
    await title('Sujet z1');
    await user.keyboard('u');
    await title(inbox);
    await waitFor(() => {
      expect(mail.api.updateMessage).toHaveBeenLastCalledWith('z1', { seen: false });
    });
  });

  it('keeps what was typed while the folders were loading', async () => {
    const mail = fakeMail();
    const answer = mail.api.listMailboxes.getMockImplementation();
    let release: () => void = () => undefined;
    mail.api.listMailboxes.mockImplementation(async () => {
      await new Promise<void>((resolve) => (release = resolve));
      return answer?.() ?? [];
    });
    const { user } = open('/mail', mail);
    const field = await screen.findByRole<HTMLInputElement>('searchbox');
    await user.type(field, 'S');
    await act(async () => {
      release();
      await Promise.resolve();
    });
    await title(inbox);
    expect(field.value).toBe('S');
  });

  it('closes the drawer alone with Escape', async () => {
    const { user } = open('/mail/inbox/m1');
    await title('Sujet m1');
    await user.click(screen.getByRole('button', { name: t.folders }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('heading', { level: 1, name: 'Sujet m1' })).toBeTruthy();
  });

  it('opens the next page of the list when the keys reach its end', async () => {
    const mail = fakeMail(4);
    const answer = mail.api.listMessages.getMockImplementation();
    mail.api.listMessages.mockImplementation(async (options) => {
      const all = (await answer?.(options))?.items ?? [];
      return options.cursor === undefined
        ? { items: all.slice(0, 2), next: 'suite' }
        : { items: all.slice(2), next: null };
    });
    const { user } = open('/mail/inbox/m2', mail);
    await title('Sujet m2');
    await row('m2');
    await user.keyboard('j');
    await title('Sujet m3');
  });
});
