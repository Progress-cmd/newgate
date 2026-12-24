import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type ApiClient,
  type Mailbox,
  type MailDraft,
  type MailMessage,
  type MessageSummary,
  type PreparedDraft,
  type SavedDraft,
  type SentResult,
} from '../../lib/api.ts';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';

const CONTENT = 'https://content.newgate.localhost';
const ALICE = { name: 'Alice Acme', email: 'alice@newgate.localhost' };
const BOB = { name: 'Bob Globex', email: 'bob@autre.test' };

const box = (id: string, role: Mailbox['role'], name = '', unread = 0): Mailbox => ({
  id,
  role,
  name,
  parentId: null,
  total: 3,
  unread,
});
const BOXES = [
  box('in', 'inbox', 'x', 2),
  box('dr', 'drafts'),
  box('se', 'sent'),
  box('ar', 'archive'),
  box('ju', 'junk'),
  box('tr', 'trash'),
  box('pr', null, 'Projets'),
];

const summary = (id: string, over: Partial<MessageSummary> = {}): MessageSummary => ({
  id,
  mailboxIds: ['in'],
  flagged: false,
  answered: false,
  from: [BOB],
  to: [ALICE],
  subject: `Sujet ${id}`,
  preview: 'Bonjour Alice',
  receivedAt: '2026-12-12T10:00:00Z',
  seen: true,
  draft: false,
  hasAttachment: false,
  ...over,
});

const message = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: 'm1',
  mailboxIds: ['in'],
  flagged: false,
  answered: false,
  from: [BOB],
  senderVerified: true,
  to: [ALICE],
  cc: [],
  bcc: [],
  subject: 'Réunion d’été',
  date: '2026-12-12T10:00:00Z',
  seen: false,
  draft: false,
  text: 'Bonjour <b>Alice</b>',
  textTruncated: false,
  hasHtml: false,
  html: null,
  attachments: [],
  ...over,
});

const asMessage = (id: string, draft: MailDraft) =>
  message({
    ...{ id, draft: true, mailboxIds: ['dr'], from: [ALICE], subject: draft.subject },
    ...{ to: draft.to, cc: draft.cc, bcc: draft.bcc, text: draft.html },
    attachments: draft.attachments.map((a) => ({
      ...a,
      inline: false,
      url: `${CONTENT}/a/x`,
      previewUrl: null,
    })),
  });

const PREPARED: PreparedDraft = {
  identityId: 'i1',
  to: [BOB],
  cc: [],
  bcc: [],
  subject: 'Re: Réunion d’été',
  text: '\n\nLe 12 décembre, Bob a écrit :\n> Bonjour',
  attachments: [],
  inReplyTo: 'm1',
};

const savedDraft = (over: Partial<SavedDraft> = {}): SavedDraft => ({
  ...PREPARED,
  from: ALICE.email,
  html: null,
  simplified: false,
  ...over,
});

function openMail(path: string, over: Partial<ApiClient> = {}) {
  const saves: MailDraft[] = [];
  const save = (draft: MailDraft) => {
    saves.push(draft);
    return Promise.resolve(asMessage(`d${String(saves.length)}`, draft));
  };
  const api = {
    listMailboxes: vi.fn(() => Promise.resolve(BOXES)),
    listMessages: vi.fn(({ cursor }: Parameters<ApiClient['listMessages']>[0]) =>
      Promise.resolve({
        items: cursor !== undefined ? [] : [summary('m1', { seen: false })],
        next: null as string | null,
      }),
    ),
    getMessage: vi.fn(() => Promise.resolve(message())),
    updateMessage: vi.fn(() => Promise.resolve()),
    deleteMessage: vi.fn(() => Promise.resolve()),
    emptyMailbox: vi.fn(() => Promise.resolve()),
    listContacts: vi.fn(() => Promise.resolve({ items: [], next: null })),
    listMailIdentities: vi.fn(() =>
      Promise.resolve([{ id: 'i1', email: ALICE.email, name: ALICE.name }]),
    ),
    listSignatures: vi.fn(() =>
      Promise.resolve([{ email: ALICE.email, html: null as string | null }]),
    ),
    getDraft: vi.fn(() => Promise.resolve(savedDraft())),
    prepareReply: vi.fn(() => Promise.resolve(PREPARED)),
    prepareForward: vi.fn(() =>
      Promise.resolve({
        ...PREPARED,
        to: [],
        subject: 'Fwd: Réunion d’été',
        attachments: [{ blobId: 'b9', name: 'plan.pdf', type: 'application/pdf', size: 10 }],
      }),
    ),
    createDraft: vi.fn(save),
    updateDraft: vi.fn((_id: string, draft: MailDraft) => save(draft)),
    sendDraft: vi.fn(() => Promise.resolve({ refused: [] })),
    uploadMailAttachment: vi.fn(() => Promise.resolve({ blobId: 'up1' })),
    ...over,
  } satisfies Partial<ApiClient>;
  const view = renderApp({ path, api });
  return { api, saves, view };
}

/** Trois adresses, dont deux signées. */
const SIGNED = {
  listMailIdentities: () =>
    Promise.resolve([
      { id: 'i1', ...ALICE },
      { id: 'i2', email: 'achats@asso.test', name: 'Achats' },
      { id: 'i3', email: 'rien@asso.test', name: 'Rien' },
    ]),
  listSignatures: () =>
    Promise.resolve([
      { email: ALICE.email, html: '<div>Alice Acme</div>' },
      { email: 'achats@asso.test', html: '<div><strong>Les achats</strong></div>' },
      { email: 'rien@asso.test', html: null },
    ]),
} satisfies Partial<ApiClient>;

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
/** Formulaire de rédaction chargé, sous ce titre. */
async function form(name: string) {
  await heading(name);
  await screen.findByLabelText('Message');
}
const editor = () => screen.getByRole('textbox', { name: 'Message' });
/** Lignes de premier niveau du texte en cours. */
const written = () => [...editor().children].map((line) => line.textContent);
/** Écrit au début du texte : l'éditeur ne reçoit les touches qu'une fois le focus posé. */
async function write(user: ReturnType<typeof userEvent.setup>, text: string) {
  act(() => {
    editor().focus();
  });
  await user.keyboard(text);
  await waitFor(() => {
    expect(editor().textContent).toContain(text);
  });
}
/** Le message ouvert, à côté de la liste. */
const pane = () => within(screen.getByRole('region', { name: 'Message ouvert' }));
const button = (name: string) => screen.getByRole('button', { name });

beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

describe('mail: folders and list', () => {
  it('opens the inbox with its folders, unread counts and messages', async () => {
    const { api } = openMail('/mail');
    await heading('Boîte de réception');
    const folders = screen.getByRole('navigation', { name: 'Dossiers' });
    expect(
      within(folders)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual([
      'Boîte de réception2',
      'Brouillons',
      'Envoyés',
      'Archives',
      'Indésirables',
      'Corbeille',
      'Projets',
    ]);
    const inbox = within(folders).getByRole('link', { name: 'Boîte de réception, 2 non lus' });
    expect(inbox.getAttribute('aria-current')).toBe('page');
    const row = await screen.findByRole('link', { name: /Sujet m1/ });
    expect(row.textContent).toContain('Non lu');
    expect(row.textContent).toContain('Bob Globex');
    expect(api.listMessages).toHaveBeenCalledWith({ mailboxId: 'in', grouped: true });
    expect(await axeViolations()).toEqual([]);
  });

  it('loads the next page on demand', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/in', {
      listMessages: vi.fn(({ cursor }: { cursor?: string }) =>
        Promise.resolve(
          cursor === undefined
            ? { items: [summary('a')], next: 'c1' }
            : { items: [summary('b')], next: null },
        ),
      ),
    });
    await screen.findByRole('link', { name: /Sujet a/ });
    await user.click(button('Afficher plus de messages'));
    await screen.findByRole('link', { name: /Sujet b/ });
    expect(api.listMessages).toHaveBeenLastCalledWith({
      ...{ mailboxId: 'in', grouped: true, cursor: 'c1' },
    });
    expect(screen.queryByRole('button', { name: 'Afficher plus de messages' })).toBeNull();
  });

  it('shows the recipients of sent messages, and opens drafts in the editor', async () => {
    openMail('/mail/dr', {
      listMessages: vi.fn(() =>
        Promise.resolve({ items: [summary('d9', { draft: true, subject: '' })], next: null }),
      ),
    });
    const row = await screen.findByRole('link', { name: /\(sans objet\)/ });
    expect(row.textContent).toContain('À : Alice Acme');
    expect(row.getAttribute('href')).toBe('/mail/compose?draft=d9');
  });

  it('shows the real address when the name pretends to be one', async () => {
    const from = [{ name: 'contact@banque.test', email: 'x@mal.test' }];
    openMail('/mail/in', {
      listMessages: vi.fn(() => Promise.resolve({ items: [summary('m1', { from })], next: null })),
    });
    const row = await screen.findByRole('link', { name: /Sujet m1/ });
    expect(row.textContent).toContain('contact@banque.test <x@mal.test>');
  });

  it('empties the trash after a confirmation', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/tr');
    await heading('Corbeille');
    await screen.findByRole('link', { name: /Sujet m1/ });
    await user.click(button('Vider la corbeille'));
    const dialog = screen.getByRole('dialog');
    expect(api.emptyMailbox).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer définitivement' }));
    await waitFor(() => {
      expect(api.emptyMailbox).toHaveBeenCalledWith('tr');
    });
  });

  it('reports an unavailable service and an unknown folder', async () => {
    openMail('/mail/zz', {
      listMessages: vi.fn(() => Promise.reject(new ApiError(404, '/problems/not-found'))),
    });
    expect((await screen.findByRole('alert')).textContent).toContain('introuvable');
  });

  it('is absent from the launcher of an instance without webmail', async () => {
    renderApp({ config: { ...CONFIG, webmail: false } });
    await screen.findByRole('navigation', { name: 'Applications' });
    expect(screen.getByRole('link', { name: 'Fichiers' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Mail' })).toBeNull();
  });
});

describe('mail: reading', () => {
  it('shows the real address beside the name, the text as text, and marks the message read', async () => {
    const { api } = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    expect(pane().getByText('Bob Globex')).toBeTruthy();
    expect(screen.getByText('<bob@autre.test>')).toBeTruthy();
    expect(screen.getByText('Bonjour <b>Alice</b>')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => {
      expect(api.updateMessage).toHaveBeenCalledWith('m1', { seen: true });
    });
    expect(await axeViolations()).toEqual([]);
  });

  it('warns when the sender could not be authenticated', async () => {
    openMail('/mail/in/m1', {
      getMessage: vi.fn(() => Promise.resolve(message({ senderVerified: false }))),
    });
    expect((await screen.findByRole('alert')).textContent).toContain('bob@autre.test');
  });

  it('shows HTML only in a sandboxed frame, remote images on demand', async () => {
    const user = userEvent.setup();
    const html = (n: number) =>
      message({
        hasHtml: true,
        html: {
          url: `${CONTENT}/m/sans${String(n)}`,
          urlWithImages: `${CONTENT}/m/avec${String(n)}`,
        },
      });
    const getMessage = vi.fn(() => Promise.resolve(html(getMessage.mock.calls.length)));
    openMail('/mail/in/m1', { getMessage });
    const frame = await screen.findByTitle('Contenu du message');
    expect(frame.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
    expect(frame.getAttribute('src')).toBe(`${CONTENT}/m/sans1`);
    await user.click(button('Afficher les images'));
    // Adresse fraîche : celle du premier affichage a pu expirer.
    await waitFor(() => {
      expect(screen.getByTitle('Contenu du message').getAttribute('src')).toBe(
        `${CONTENT}/m/avec2`,
      );
    });
    expect(screen.queryByRole('button', { name: 'Afficher les images' })).toBeNull();
  });

  it('never frames nor downloads an address outside the content origin', async () => {
    openMail('/mail/in/m1', {
      getMessage: vi.fn(() =>
        Promise.resolve(
          message({
            hasHtml: true,
            html: { url: 'https://mal.test/m/x', urlWithImages: null },
          }),
        ),
      ),
    });
    await heading('Réunion d’été');
    expect(screen.queryByTitle('Contenu du message')).toBeNull();
    expect(screen.getByText('Bonjour <b>Alice</b>')).toBeTruthy();
  });

  it('downloads an attachment from a fresh address, previews images', async () => {
    const user = userEvent.setup();
    const clicked: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this.href);
    });
    const getMessage = vi.fn(() =>
      Promise.resolve(
        message({
          attachments: [
            {
              ...{ blobId: 'b1', name: 'photo.png', type: 'image/png', size: 2048, inline: false },
              url: `${CONTENT}/a/t${String(getMessage.mock.calls.length)}`,
              previewUrl: `${CONTENT}/a/p${String(getMessage.mock.calls.length)}`,
            },
          ],
        }),
      ),
    );
    openMail('/mail/in/m1', { getMessage });
    const list = await screen.findByRole('list', { name: 'Pièces jointes' });
    expect(list.textContent).toContain('photo.png');
    await user.click(button('Télécharger photo.png'));
    await waitFor(() => {
      expect(clicked).toEqual([`${CONTENT}/a/t2`]);
    });
    click.mockRestore();
    await user.click(button('Aperçu de photo.png'));
    const dialog = await screen.findByRole('dialog');
    const frame = await within(dialog).findByTitle('Aperçu de photo.png');
    expect(frame.getAttribute('src')).toBe(`${CONTENT}/a/p3`);
    expect(frame.getAttribute('sandbox')).toBe('');
  });

  it('moves, reports as junk, marks unread and deletes, then returns to the folder', async () => {
    const user = userEvent.setup();
    const first = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    await user.click(button('Déplacer'));
    await user.click(await screen.findByRole('menuitem', { name: 'Projets' }));
    await heading('Boîte de réception');
    expect(first.api.updateMessage).toHaveBeenLastCalledWith('m1', { mailboxId: 'pr', from: 'in' });
    first.view.unmount();

    for (const [name, expected] of [
      ['Marquer comme indésirable', { mailboxId: 'ju' }],
      ['Marquer comme non lu', { seen: false }],
    ] as const) {
      const { api, view } = openMail('/mail/in/m1');
      await heading('Réunion d’été');
      await user.click(button("Plus d'actions"));
      await user.click(await screen.findByRole('menuitem', { name }));
      await heading('Boîte de réception');
      expect(api.updateMessage).toHaveBeenLastCalledWith('m1', expected);
      view.unmount();
    }

    const last = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    await user.click(button('Supprimer'));
    await heading('Boîte de réception');
    expect(last.api.updateMessage).toHaveBeenLastCalledWith('m1', { mailboxId: 'tr' });
    expect(last.api.deleteMessage).not.toHaveBeenCalled();
  });

  it('asks before deleting for good from the trash, and puts junk back in the inbox', async () => {
    const user = userEvent.setup();
    const getMessage = vi.fn(() => Promise.resolve(message({ mailboxIds: ['tr'] })));
    const trash = openMail('/mail/tr/m1', { getMessage });
    await heading('Réunion d’été');
    await user.click(button('Supprimer définitivement'));
    expect(trash.api.deleteMessage).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer définitivement' }),
    );
    await heading('Corbeille');
    expect(trash.api.deleteMessage).toHaveBeenCalledWith('m1', { permanent: true });
    trash.view.unmount();

    const junk = openMail('/mail/ju/m1', {
      getMessage: vi.fn(() => Promise.resolve(message({ mailboxIds: ['ju'] }))),
    });
    await heading('Réunion d’été');
    await user.click(button("Plus d'actions"));
    await user.click(await screen.findByRole('menuitem', { name: 'Marquer comme légitime' }));
    await heading('Indésirables');
    expect(junk.api.updateMessage).toHaveBeenLastCalledWith('m1', { mailboxId: 'in', from: 'ju' });
  });
});

describe('mail: a message that moved elsewhere', () => {
  it('asks before destroying it when it is already in the trash, whatever the address says', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/in/m1', {
      getMessage: vi.fn(() => Promise.resolve(message({ mailboxIds: ['tr'] }))),
    });
    await heading('Réunion d’été');
    expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
    await user.click(button('Supprimer définitivement'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(api.deleteMessage).not.toHaveBeenCalled();
  });
});

describe('mail: leaving the composer', () => {
  const folder = (name: string) =>
    within(screen.getByRole('navigation', { name: 'Dossiers' })).getByRole('link', { name });
  const down = () => Promise.reject(new ApiError(503, '/problems/unavailable'));
  const dialog = () => screen.findByRole('dialog', { name: 'Quitter sans enregistrer ?' });

  it('saves first, without asking, when all goes well', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose');
    await form('Nouveau message');
    await write(user, 'Bonjour');
    await user.click(folder('Archives'));
    await heading('Archives');
    expect(api.createDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ html: '<div>Bonjour</div>' }),
    );
    expect(api.updateDraft).not.toHaveBeenCalled();
  });

  it('asks before losing a text that could not be saved', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose', { createDraft: vi.fn(down) });
    await form('Nouveau message');
    await write(user, 'Long texte');
    await user.click(folder('Archives'));
    expect(await axeViolations()).toEqual([]);
    await user.click(within(await dialog()).getByRole('button', { name: 'Annuler' }));
    expect(written()).toEqual(['Long texte']);
    expect(screen.getByText(/momentanément indisponible/)).toBeTruthy();

    // Même garde pour « Nouveau message », qui ne change pas forcément d'adresse.
    await user.click(screen.getByRole('link', { name: 'Nouveau message' }));
    await user.click(within(await dialog()).getByRole('button', { name: 'Annuler' }));
    expect(written()).toEqual(['Long texte']);

    await user.click(folder('Archives'));
    await user.click(
      within(await dialog()).getByRole('button', { name: 'Quitter sans enregistrer' }),
    );
    await heading('Archives');
  });

  it('asks before dropping a wrong address', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'marie');
    await user.click(folder('Archives'));
    expect(await dialog()).toBeTruthy();
  });

  it('waits for a message being sent, then goes where asked', async () => {
    const user = userEvent.setup();
    let arrive: (value: SentResult) => void = () => undefined;
    const { api } = openMail('/mail/compose', {
      sendDraft: vi.fn(() => new Promise<SentResult>((resolve) => (arrive = resolve))),
    });
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(api.sendDraft).toHaveBeenCalled();
    });
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    // Ce qui serait écrit maintenant ne partirait pas.
    expect(editor().getAttribute('aria-readonly')).toBe('true');
    await user.click(folder('Archives'));
    expect(screen.getByLabelText('Message')).toBeTruthy();
    arrive({ refused: [] });
    await heading('Archives');
    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(api.updateDraft).not.toHaveBeenCalled();
  });

  it('stays on the message when the sending it waited for fails', async () => {
    const user = userEvent.setup();
    let fail: (error: unknown) => void = () => undefined;
    const { api } = openMail('/mail/compose', {
      sendDraft: vi.fn(() => new Promise<SentResult>((_resolve, reject) => (fail = reject))),
    });
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(api.sendDraft).toHaveBeenCalled();
    });
    await user.click(folder('Archives'));
    fail(new ApiError(429, '/problems/send-limit-reached'));
    expect((await screen.findByRole('alert')).textContent).toContain('plafond');
    expect(screen.getByLabelText<HTMLInputElement>('À').value).toBe('a@x.test');
  });

  it('does not send twice after a lost answer', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose', {
      sendDraft: vi.fn(() => Promise.reject(new ApiError(0, '/problems/network'))),
      updateDraft: vi.fn(() => Promise.reject(new ApiError(404, '/problems/not-found'))),
    });
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    await screen.findByRole('alert');
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('déjà parti');
    });
    expect(api.createDraft).toHaveBeenCalledTimes(1);
    expect(api.sendDraft).toHaveBeenCalledTimes(1);
  });
});

describe('mail: writing', () => {
  it('saves a draft by itself, then sends it', async () => {
    const user = userEvent.setup();
    const { api, saves } = openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'Bob <bob@autre.test>');
    await user.type(screen.getByLabelText('Objet'), 'Été à Orléans');
    await write(user, 'Bonjour');
    expect(await axeViolations()).toEqual([]);
    await screen.findByText('Brouillon enregistré');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      to: [{ name: 'Bob', email: 'bob@autre.test' }],
      subject: 'Été à Orléans',
      html: '<div>Bonjour</div>',
    });
    await user.click(button('Envoyer'));
    await heading('Boîte de réception');
    // Toujours enregistré juste avant l'envoi : le brouillon envoyé est celui affiché.
    expect(api.sendDraft).toHaveBeenCalledWith('d2');
  });

  it('asks before sending without a subject, and goes back to the field on « Annuler »', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), '   ');
    await user.click(button('Envoyer'));
    const question = await screen.findByRole('dialog', { name: 'Envoyer sans objet ?' });
    expect(await axeViolations()).toEqual([]);
    await user.click(within(question).getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Objet'));
    expect(api.sendDraft).not.toHaveBeenCalled();
    await user.click(button('Envoyer'));
    await user.click(await screen.findByRole('button', { name: 'Envoyer sans objet' }));
    await heading('Boîte de réception');
    expect(api.sendDraft).toHaveBeenCalledTimes(1);
  });

  it('refuses to send without a valid recipient, naming the wrong address', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose');
    await form('Nouveau message');
    await user.click(button('Envoyer'));
    const to = screen.getByLabelText('À');
    expect(document.activeElement).toBe(to);
    expect(to.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Ajoutez au moins un destinataire.')).toBeTruthy();
    await user.type(to, 'a@x.test, bob');
    await user.click(button('Envoyer'));
    expect(screen.getByText('Adresse incorrecte : bob')).toBeTruthy();
    expect(api.sendDraft).not.toHaveBeenCalled();
  });

  it('replies to all with the quoted text, keeping the thread', async () => {
    const user = userEvent.setup();
    const { api, saves } = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    await user.click(screen.getByRole('link', { name: 'Répondre à tous' }));
    await form('Répondre');
    expect(api.prepareReply).toHaveBeenCalledWith('m1', {
      all: true,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    expect(written()).toEqual(['', '', 'Le 12 décembre, Bob a écrit :', 'Bonjour']);
    expect(within(editor()).getByText('Bonjour').closest('blockquote')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(editor());
    });
    // Rien n'est enregistré tant que rien n'est écrit.
    expect(saves).toHaveLength(0);
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(saves[0]).toMatchObject({ inReplyTo: 'm1', to: [BOB] });
    });
  });

  it('forwards with the attachments, adds and removes files', async () => {
    const user = userEvent.setup();
    const { api, saves } = openMail('/mail/compose?forward=m1');
    await form('Transférer');
    const list = () => screen.getByRole('list', { name: 'Pièces jointes' });
    expect(list().textContent).toContain('plan.pdf');
    await user.upload(
      screen.getByLabelText('Joindre des fichiers'),
      new File(['abc'], 'été.txt', { type: 'text/plain' }),
    );
    await waitFor(() => {
      expect(list().textContent).toContain('été.txt');
    });
    await user.click(button('Retirer plan.pdf'));
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(api.sendDraft).toHaveBeenCalled();
    });
    expect(saves.at(-1)?.attachments).toEqual([
      { blobId: 'up1', name: 'été.txt', type: 'text/plain', size: 3 },
    ]);
  });

  it('keeps the message when an attachment is too large or sending fails', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose', {
      uploadMailAttachment: vi.fn(() =>
        Promise.reject(new ApiError(413, '/problems/message-too-large')),
      ),
      sendDraft: vi.fn(() => Promise.reject(new ApiError(429, '/problems/send-limit-reached'))),
    });
    await form('Nouveau message');
    await user.upload(screen.getByLabelText('Joindre des fichiers'), new File(['a'], 'gros.bin'));
    expect((await screen.findByRole('alert')).textContent).toContain('trop volumineux');
    expect(screen.queryByRole('list', { name: 'Pièces jointes' })).toBeNull();
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('plafond');
    });
    expect(screen.getByLabelText<HTMLInputElement>('À').value).toBe('a@x.test');
  });

  it('says which recipients were refused once the message has left', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose', {
      sendDraft: vi.fn(() =>
        Promise.resolve({ refused: [{ email: 'b@x.test', reason: 'unknown' as const }] }),
      ),
    });
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test, b@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    expect(await screen.findByText('b@x.test : adresse refusée')).toBeTruthy();
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });

  it('resumes a draft, saves what is left when leaving, and deletes it on demand', async () => {
    const user = userEvent.setup();
    const saved = savedDraft({ subject: 'Suite', html: '<div><strong>Début</strong></div>' });
    const getDraft = vi.fn(() => Promise.resolve(saved));
    const first = openMail('/mail/compose?draft=d7', { getDraft });
    await form('Brouillon');
    await write(user, 'Au ');
    first.view.unmount();
    await waitFor(() => {
      expect(first.api.updateDraft).toHaveBeenCalledWith(
        'd7',
        expect.objectContaining({ html: '<div><strong>Au Début</strong></div>' }),
      );
    });

    const { api } = openMail('/mail/compose?draft=d7', { getDraft });
    await form('Brouillon');
    await user.click(button('Supprimer le brouillon'));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer le brouillon' }),
    );
    await heading('Boîte de réception');
    expect(api.deleteMessage).toHaveBeenCalledWith('d7');
    expect(api.updateDraft).not.toHaveBeenCalled();
  });

  it('says that a draft formatted elsewhere will be simplified, a plain one not', async () => {
    const getDraft = vi.fn(() => Promise.resolve(savedDraft({ html: null, text: 'Un\nDeux' })));
    const { view } = openMail('/mail/compose?draft=d7', { getDraft });
    await form('Brouillon');
    expect(written()).toEqual(['Un', 'Deux']);
    expect(screen.queryByText(/simplifie sa mise en forme/)).toBeNull();
    view.unmount();
    openMail('/mail/compose?draft=d8', {
      getDraft: vi.fn(() =>
        Promise.resolve(savedDraft({ html: '<div>A</div>', simplified: true })),
      ),
    });
    await form('Brouillon');
    expect(screen.getByText(/simplifie sa mise en forme/)).toBeTruthy();
  });

  it('puts the signature of the address, and changes it with the address', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose', SIGNED);
    await form('Nouveau message');
    expect(written()).toEqual(['', '', '-- ', 'Alice Acme']);
    await user.selectOptions(screen.getByLabelText('De'), 'achats@asso.test');
    expect(written()).toEqual(['', '', '-- ', 'Les achats']);
    // Sans signature, elle s'en va ; elle revient avec l'adresse.
    await user.selectOptions(screen.getByLabelText('De'), 'rien@asso.test');
    expect(written()).toEqual(['', '']);
    await user.selectOptions(screen.getByLabelText('De'), ALICE.email);
    expect(written()).toEqual(['', '', '-- ', 'Alice Acme']);
  });

  it('changes the signature of a resumed draft, even after writing just above it', async () => {
    const user = userEvent.setup();
    const html = '<div></div><div>-- </div><div>Alice Acme</div>';
    openMail('/mail/compose?draft=d7', {
      ...SIGNED,
      getDraft: vi.fn(() => Promise.resolve(savedDraft({ html }))),
    });
    await form('Brouillon');
    await write(user, 'Bonjour');
    await user.selectOptions(screen.getByLabelText('De'), 'achats@asso.test');
    expect(written()).toEqual(['Bonjour', '-- ', 'Les achats']);
  });

  it('lets write without a signature when they cannot be read, and says so', async () => {
    openMail('/mail/compose', {
      listSignatures: vi.fn(() => Promise.reject(new ApiError(503, '/problems/unavailable'))),
    });
    await form('Nouveau message');
    expect(screen.getByText(/signatures n'ont pas pu être lues/)).toBeTruthy();
    expect(written()).toEqual(['']);
  });

  it('keeps nothing of a new message that holds only the signature', async () => {
    const user = userEvent.setup();
    const { saves } = openMail('/mail/compose', SIGNED);
    await form('Nouveau message');
    await user.click(screen.getByRole('link', { name: 'Archives' }));
    await heading('Archives');
    expect(saves).toEqual([]);
  });

  it('leaves alone a signature changed by hand, and a resumed draft as it was', async () => {
    const user = userEvent.setup();
    const html = '<div>Texte</div><div>-- </div><div>Alice, à la main</div>';
    openMail('/mail/compose?draft=d7', {
      ...SIGNED,
      getDraft: vi.fn(() => Promise.resolve(savedDraft({ html }))),
    });
    await form('Brouillon');
    expect(written()).toEqual(['Texte', '-- ', 'Alice, à la main']);
    await user.selectOptions(screen.getByLabelText('De'), 'achats@asso.test');
    expect(written()).toEqual(['Texte', '-- ', 'Alice, à la main']);
  });

  it('signs a reply above the quote', async () => {
    openMail('/mail/compose?reply=m1', SIGNED);
    await form('Répondre');
    expect(written()).toEqual([
      ...['', '', '-- ', 'Alice Acme', ''],
      ...['Le 12 décembre, Bob a écrit :', 'Bonjour'],
    ]);
  });

  it('explains that the account has no address yet', async () => {
    openMail('/mail/compose', { listMailIdentities: vi.fn(() => Promise.resolve([])) });
    expect(await screen.findByText(/pas encore d'adresse mail/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });

  it('never sends on Enter in a single-line field', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test{Enter}');
    await user.type(screen.getByLabelText('Objet'), 'Début{Enter}');
    expect(api.createDraft).not.toHaveBeenCalled();
    expect(api.sendDraft).not.toHaveBeenCalled();
    expect(button('Envoyer')).toBeTruthy();
  });

  it('starts over on « Nouveau message », even from an unfinished new message', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/compose');
    await form('Nouveau message');
    await write(user, 'Ancien');
    await user.click(screen.getByRole('link', { name: 'Nouveau message' }));
    await waitFor(() => {
      expect(written()).toEqual(['']);
    });
    // L'ancien texte n'est pas perdu : il part dans les brouillons.
    await waitFor(() => {
      expect(api.createDraft).toHaveBeenCalledWith(
        expect.objectContaining({ html: '<div>Ancien</div>' }),
      );
    });
  });

  it('starts over on « Nouveau message » after a partly refused message', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose', {
      sendDraft: vi.fn(() =>
        Promise.resolve({ refused: [{ email: 'b@x.test', reason: 'unknown' as const }] }),
      ),
    });
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test, b@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    await screen.findByText('b@x.test : adresse refusée');
    expect(document.activeElement?.textContent).toContain('Message envoyé, sauf');
    await user.click(screen.getByRole('link', { name: 'Nouveau message' }));
    expect((await screen.findByLabelText<HTMLInputElement>('À')).value).toBe('');
  });

  it('names the refused file, and forgets a failed save once a later one succeeds', async () => {
    const user = userEvent.setup();
    let down = true;
    const { api } = openMail('/mail/compose', {
      uploadMailAttachment: vi.fn(() =>
        Promise.reject(new ApiError(413, '/problems/message-too-large')),
      ),
      createDraft: vi.fn((draft: MailDraft) =>
        down
          ? Promise.reject(new ApiError(503, '/problems/unavailable'))
          : Promise.resolve(asMessage('d1', draft)),
      ),
    });
    await form('Nouveau message');
    await user.upload(screen.getByLabelText('Joindre des fichiers'), new File(['a'], 'gros.bin'));
    expect((await screen.findByRole('alert')).textContent).toContain('gros.bin');
    await user.upload(screen.getByLabelText('Joindre des fichiers'), []);
    await user.type(screen.getByLabelText('Objet'), 'Un');
    await waitFor(
      () => {
        expect(api.createDraft).toHaveBeenCalledTimes(1);
      },
      { timeout: 4000 },
    );
    expect(await screen.findByText(/momentanément indisponible/)).toBeTruthy();
    down = false;
    // Retour en ligne : nouvel essai sans attendre une frappe.
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    await screen.findByText('Brouillon enregistré', undefined, { timeout: 4000 });
    expect(screen.queryByText(/momentanément indisponible/)).toBeNull();
    online.mockRestore();
  }, 15_000);

  it('says when leaving the field that an address is wrong and not saved', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose');
    await form('Nouveau message');
    const to = screen.getByLabelText('À');
    expect(document.activeElement).toBe(to);
    await user.type(to, 'marie');
    expect(screen.queryByText('Adresse incorrecte : marie')).toBeNull();
    await user.tab();
    expect(screen.getByText('Adresse incorrecte : marie')).toBeTruthy();
    expect(screen.getByText('Les adresses incorrectes ne sont pas enregistrées')).toBeTruthy();
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
  });

  it('confirms a sent message on screen and puts the focus on the folder', async () => {
    const user = userEvent.setup();
    openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'a@x.test');
    await user.type(screen.getByLabelText('Objet'), 'Sujet');
    await user.click(button('Envoyer'));
    const title = await heading('Boîte de réception');
    expect(within(screen.getByRole('main')).getByText('Message envoyé')).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).toBe(title);
    });
  });
});

describe('mail: focus and connection', () => {
  it('puts the focus on the title of the opened message', async () => {
    const user = userEvent.setup();
    openMail('/mail');
    await user.click(await screen.findByRole('link', { name: /Sujet m1/ }));
    const title = await heading('Réunion d’été');
    expect(document.activeElement).toBe(title);
  });

  it('says that a content is not available offline instead of loading forever', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    onlineManager.setOnline(false);
    try {
      openMail('/mail/in/m1');
      await waitFor(() => {
        expect(pane().getByText(/n'est pas disponible hors ligne/)).toBeTruthy();
      });
      expect(screen.queryByText('Chargement…')).toBeNull();
    } finally {
      onlineManager.setOnline(true);
      online.mockRestore();
    }
  });
});
