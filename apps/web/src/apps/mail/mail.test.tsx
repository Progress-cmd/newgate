import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type ApiClient,
  type Mailbox,
  type MailDraft,
  type MailMessage,
  type MessageSummary,
} from '../../lib/api.ts';
import { axeViolations, CONFIG, renderApp } from '../../test-support.tsx';

const CONTENT = 'https://content.newgate.localhost';
const ALICE = { name: 'Alice Acme', email: 'alice@newgate.localhost' };
const BOB = { name: 'Bob Globex', email: 'bob@autre.test' };

const box = (id: string, role: Mailbox['role'], name = '', unread = 0): Mailbox => ({
  id,
  role,
  name,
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
  mailboxId: 'in',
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
    ...{ id, draft: true, mailboxId: 'dr', from: [ALICE], subject: draft.subject },
    ...{ to: draft.to, cc: draft.cc, bcc: draft.bcc, text: draft.text },
    attachments: draft.attachments.map((a) => ({
      ...a,
      inline: false,
      url: `${CONTENT}/a/x`,
      previewUrl: null,
    })),
  });

const PREPARED: MailDraft = {
  identityId: 'i1',
  to: [BOB],
  cc: [],
  bcc: [],
  subject: 'Re: Réunion d’été',
  text: '\n\nLe 12 décembre, Bob a écrit :\n> Bonjour',
  attachments: [],
  inReplyTo: 'm1',
};

function openMail(path: string, over: Partial<ApiClient> = {}) {
  const saves: MailDraft[] = [];
  const save = (draft: MailDraft) => {
    saves.push(draft);
    return Promise.resolve(asMessage(`d${String(saves.length)}`, draft));
  };
  const api = {
    listMailboxes: vi.fn(() => Promise.resolve(BOXES)),
    listMessages: vi.fn((id: string, cursor?: string) =>
      Promise.resolve({
        items: id === '' || cursor !== undefined ? [] : [summary('m1', { seen: false })],
        next: null as string | null,
      }),
    ),
    getMessage: vi.fn(() => Promise.resolve(message())),
    updateMessage: vi.fn(() => Promise.resolve()),
    deleteMessage: vi.fn(() => Promise.resolve()),
    emptyMailbox: vi.fn(() => Promise.resolve()),
    listMailIdentities: vi.fn(() =>
      Promise.resolve([{ id: 'i1', email: ALICE.email, name: ALICE.name }]),
    ),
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

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
/** Formulaire de rédaction chargé, sous ce titre. */
async function form(name: string) {
  await heading(name);
  await screen.findByLabelText('Message');
}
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
    expect(api.listMessages).toHaveBeenCalledWith('in', undefined);
    expect(await axeViolations()).toEqual([]);
  });

  it('loads the next page on demand', async () => {
    const user = userEvent.setup();
    const { api } = openMail('/mail/in', {
      listMessages: vi.fn((_id: string, cursor?: string) =>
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
    expect(api.listMessages).toHaveBeenLastCalledWith('in', 'c1');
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
    const user = userEvent.setup();
    renderApp({ config: { ...CONFIG, contentOrigin: null } });
    await user.click(await screen.findByRole('button', { name: 'Applications' }));
    expect(screen.getByRole('link', { name: 'Fichiers' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Mail' })).toBeNull();
  });
});

describe('mail: reading', () => {
  it('shows the real address beside the name, the text as text, and marks the message read', async () => {
    const { api } = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    expect(screen.getByText('Bob Globex')).toBeTruthy();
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
    expect(first.api.updateMessage).toHaveBeenLastCalledWith('m1', { mailboxId: 'pr' });
    first.view.unmount();

    for (const [name, expected] of [
      ['Indésirable', { mailboxId: 'ju' }],
      ['Marquer comme non lu', { seen: false }],
    ] as const) {
      const { api, view } = openMail('/mail/in/m1');
      await heading('Réunion d’été');
      await user.click(button(name));
      await heading('Boîte de réception');
      expect(api.updateMessage).toHaveBeenLastCalledWith('m1', expected);
      view.unmount();
    }

    const last = openMail('/mail/in/m1');
    await heading('Réunion d’été');
    await user.click(button('Supprimer'));
    await heading('Boîte de réception');
    expect(last.api.deleteMessage).toHaveBeenCalledWith('m1');
  });

  it('asks before deleting for good from the trash, and puts junk back in the inbox', async () => {
    const user = userEvent.setup();
    const trash = openMail('/mail/tr/m1');
    await heading('Réunion d’été');
    await user.click(button('Supprimer définitivement'));
    expect(trash.api.deleteMessage).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer définitivement' }),
    );
    await heading('Corbeille');
    expect(trash.api.deleteMessage).toHaveBeenCalledWith('m1');
    trash.view.unmount();

    const junk = openMail('/mail/ju/m1');
    await heading('Réunion d’été');
    await user.click(button('Pas indésirable'));
    await heading('Indésirables');
    expect(junk.api.updateMessage).toHaveBeenLastCalledWith('m1', { mailboxId: 'in' });
  });
});

describe('mail: writing', () => {
  it('saves a draft by itself, then sends it', async () => {
    const user = userEvent.setup();
    const { api, saves } = openMail('/mail/compose');
    await form('Nouveau message');
    await user.type(screen.getByLabelText('À'), 'Bob <bob@autre.test>');
    await user.type(screen.getByLabelText('Objet'), 'Été à Orléans');
    await user.type(screen.getByLabelText('Message'), 'Bonjour');
    expect(await axeViolations()).toEqual([]);
    await screen.findByText('Brouillon enregistré');
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      to: [{ name: 'Bob', email: 'bob@autre.test' }],
      subject: 'Été à Orléans',
      text: 'Bonjour',
    });
    await user.click(button('Envoyer'));
    await heading('Boîte de réception');
    // Toujours enregistré juste avant l'envoi : le brouillon envoyé est celui affiché.
    expect(api.sendDraft).toHaveBeenCalledWith('d2');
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
    const text = screen.getByLabelText<HTMLTextAreaElement>('Message');
    expect(text.value).toBe(PREPARED.text);
    expect(document.activeElement).toBe(text);
    expect(text.selectionStart).toBe(0);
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
    expect(screen.queryByText('gros.bin')).toBeNull();
    await user.type(screen.getByLabelText('À'), 'a@x.test');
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
    await user.click(button('Envoyer'));
    expect(await screen.findByText('b@x.test : adresse refusée')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });

  it('resumes a draft, saves what is left when leaving, and deletes it on demand', async () => {
    const user = userEvent.setup();
    const saved = asMessage('d7', { ...PREPARED, subject: 'Suite', text: 'Début' });
    const getMessage = vi.fn(() => Promise.resolve(saved));
    const first = openMail('/mail/compose?draft=d7', { getMessage });
    await form('Brouillon');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Début et fin' } });
    first.view.unmount();
    await waitFor(() => {
      expect(first.api.updateDraft).toHaveBeenCalledWith(
        'd7',
        expect.objectContaining({ text: 'Début et fin' }),
      );
    });

    const { api } = openMail('/mail/compose?draft=d7', { getMessage });
    await form('Brouillon');
    await user.click(button('Supprimer le brouillon'));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Supprimer le brouillon' }),
    );
    await heading('Boîte de réception');
    expect(api.deleteMessage).toHaveBeenCalledWith('d7');
    expect(api.updateDraft).not.toHaveBeenCalled();
  });

  it('explains that the account has no address yet', async () => {
    openMail('/mail/compose', { listMailIdentities: vi.fn(() => Promise.resolve([])) });
    expect(await screen.findByText(/pas encore d'adresse mail/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Envoyer' })).toBeNull();
  });
});
