// Façade du webmail contre un vrai Stalwart (D-76) : dossiers, liste, rédaction, envoi, réponse,
// transfert et pièces jointes.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type DraftInput,
  type EmailApi,
  type EmailContext,
  createEmailModule,
  ForbiddenSenderError,
  MailboxLimitError,
  MailboxNameTakenError,
  MailboxNotEmptiableError,
  MailboxNotEmptyError,
  MailboxProtectedError,
  MessageTooLargeError,
  NoRecipientError,
  NotDraftError,
  TextTooLongError,
  RecipientsRefusedError,
} from '../src/index.ts';
import { CAPABILITIES, MailNotAvailableError, NotFoundError } from '@newgate/module-mail';
import { CONTENT, type EmailFixture, startEmailFixture } from './support.ts';

const MIB = 2 ** 20;
let f: EmailFixture;
let email: EmailApi;
let alice: EmailContext;
let bob: EmailContext;

function context(displayName: string, changes: Partial<EmailContext> = {}): EmailContext {
  return { ...f.user(), displayName, locale: 'fr', maxMessageBytes: 5 * MIB, ...changes };
}

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({ mail: f.mail, ...CONTENT });
  alice = context('Alice Martin');
  bob = context('Bob');
  await f.addresses([
    [alice, ['alice', 'contact']],
    [bob, ['bob']],
  ]);
}, 300_000);

afterAll(async () => {
  await f.close();
});

const unique = (label: string) => `${label} ${randomUUID()}`;
const to = (...addresses: string[]) => addresses.map((address) => ({ email: address }));
const draft = (changes: Partial<DraftInput>): DraftInput => ({
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  text: '',
  attachments: [],
  ...changes,
});

async function box(ctx: EmailContext, role: string) {
  const found = (await email.listMailboxes(ctx)).find((m) => m.role === role);
  if (found === undefined) throw new Error(`dossier ${role} absent`);
  return found;
}

const list = async (ctx: EmailContext, role: string) =>
  (await email.listMessages(ctx, { mailboxId: (await box(ctx, role)).id })).items;

/** Message de ce sujet dans un dossier, attendu quelques secondes. */
async function received(ctx: EmailContext, role: string, subject: string) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const found = (await list(ctx, role)).find((m) => m.subject === subject);
    if (found !== undefined) return email.getMessage(ctx, found.id);
    if (Date.now() > deadline) throw new Error(`« ${subject} » absent de ${role}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function send(ctx: EmailContext, input: Partial<DraftInput>) {
  const { id } = await email.createDraft(ctx, draft(input));
  return email.sendDraft(ctx, id);
}

/** Message posé tel quel dans un dossier, comme le ferait un client IMAP. */
async function append(
  ctx: EmailContext,
  role: string,
  raw: string,
  keywords = {},
  receivedAt?: string,
) {
  const { blobId } = await f.mail.uploadBlob(
    ctx,
    'mail',
    new Response(raw.replaceAll('\n', '\r\n')).body ?? new ReadableStream(),
    'message/rfc822',
    MIB,
  );
  const mailboxId = (await box(ctx, role)).id;
  const { methodResponses } = await f.mail.jmap(
    ctx,
    'mail',
    [CAPABILITIES.core, CAPABILITIES.mail],
    [
      [
        'Email/import',
        {
          emails: {
            i: {
              blobId,
              mailboxIds: { [mailboxId]: true },
              keywords,
              ...(receivedAt === undefined ? {} : { receivedAt }),
            },
          },
        },
        'i',
      ],
    ],
  );
  const [, result] = methodResponses[0] as [string, { created?: { i?: { id: string } } }];
  const id = result.created?.i?.id;
  if (id === undefined) throw new Error(JSON.stringify(methodResponses));
  return id;
}

/** Appel JMAP direct, comme un autre client. */
async function jmap(ctx: EmailContext, method: string, args: Record<string, unknown>) {
  await f.mail.jmap(ctx, 'mail', [CAPABILITIES.core, CAPABILITIES.mail], [[method, args, 'x']]);
}

const rawMessage = (headers: string[], body = 'Bonjour.') =>
  ['MIME-Version: 1.0', ...headers, '', body].join('\n');

describe('dossiers', () => {
  it('opens six standard mailboxes, in order, named in the language of the user', async () => {
    const boxes = await email.listMailboxes(alice);
    expect(boxes.map((m) => [m.role, m.name])).toEqual([
      ['inbox', 'Boîte de réception'],
      ['drafts', 'Brouillons'],
      ['sent', 'Envoyés'],
      ['archive', 'Archives'],
      ['junk', 'Indésirables'],
      ['trash', 'Corbeille'],
    ]);
    const english = await email.listMailboxes({ ...alice, locale: 'en' });
    expect(english.map((m) => m.name)).toEqual([
      'Inbox',
      'Drafts',
      'Sent',
      'Archive',
      'Junk',
      'Trash',
    ]);
    // Rien n'est recréé à la visite suivante.
    expect(english.map((m) => m.id)).toEqual(boxes.map((m) => m.id));
  });
});

describe('dossiers de l’utilisateur', () => {
  it('creates, renames and deletes a folder, listed after the standard ones', async () => {
    const owner = context('Archiviste');
    const created = await email.createMailbox(owner, 'Factures');
    expect(created).toMatchObject({ role: null, name: 'Factures', parentId: null, total: 0 });
    await email.renameMailbox(owner, created.id, 'Reçus');
    expect((await email.listMailboxes(owner)).at(-1)).toMatchObject({
      id: created.id,
      role: null,
      name: 'Reçus',
    });
    await email.deleteMailbox(owner, created.id);
    expect((await email.listMailboxes(owner)).every((m) => m.role !== null)).toBe(true);
    await expect(email.renameMailbox(owner, created.id, 'x')).rejects.toBeInstanceOf(NotFoundError);
    await expect(email.deleteMailbox(owner, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses a name already used, also by a standard folder in the language of the user', async () => {
    const owner = context('Doublon');
    const { id } = await email.createMailbox(owner, 'Voyages');
    await expect(email.createMailbox(owner, ' voyages ')).rejects.toBeInstanceOf(
      MailboxNameTakenError,
    );
    await expect(email.createMailbox(owner, 'Envoyés')).rejects.toBeInstanceOf(
      MailboxNameTakenError,
    );
    const other = await email.createMailbox(owner, 'Maison');
    await expect(email.renameMailbox(owner, other.id, 'Voyages')).rejects.toBeInstanceOf(
      MailboxNameTakenError,
    );
    // Changer la casse de son propre nom n'est pas un doublon.
    await email.renameMailbox(owner, id, 'VOYAGES');
  });

  it('creates a folder inside another, whose name is only taken there', async () => {
    const owner = context('Rangée');
    const work = await email.createMailbox(owner, 'Travail');
    const bills = await email.createMailbox(owner, 'Factures', work.id);
    expect(bills).toMatchObject({ name: 'Factures', parentId: work.id });
    await expect(email.createMailbox(owner, 'factures', work.id)).rejects.toBeInstanceOf(
      MailboxNameTakenError,
    );
    const root = await email.createMailbox(owner, 'Factures');
    expect(root.parentId).toBeNull();
    // « Envoyés » n'est réservé qu'à la racine.
    await email.createMailbox(owner, 'Envoyés', work.id);
    await expect(email.createMailbox(owner, 'x', 'zzzzzz')).rejects.toBeInstanceOf(NotFoundError);
    // Dix niveaux, « Travail » compris.
    let deep = work;
    for (let i = 0; i < 9; i++) deep = await email.createMailbox(owner, 'n', deep.id);
    await expect(email.createMailbox(owner, 'n', deep.id)).rejects.toBeInstanceOf(
      MailboxLimitError,
    );
  });

  it('never deletes a standard folder, nor one that still holds messages or folders', async () => {
    const owner = context('Prudente');
    const inbox = await box(owner, 'inbox');
    await expect(email.renameMailbox(owner, inbox.id, 'x')).rejects.toBeInstanceOf(
      MailboxProtectedError,
    );
    await expect(email.deleteMailbox(owner, inbox.id)).rejects.toBeInstanceOf(
      MailboxProtectedError,
    );
    const { id } = await email.createMailbox(owner, 'Plein');
    const message = await append(owner, 'inbox', rawMessage(['Subject: s', 'From: x@autre.test']));
    await email.updateMessage(owner, message, { mailboxId: id });
    await expect(email.deleteMailbox(owner, id)).rejects.toBeInstanceOf(MailboxNotEmptyError);
    expect((await email.getMessage(owner, message)).mailboxId).toBe(id);
    // Un sous-dossier, créé par un autre client, retient aussi son parent.
    const parent = await email.createMailbox(owner, 'Parent');
    await jmap(owner, 'Mailbox/set', { create: { c: { name: 'Enfant', parentId: parent.id } } });
    await expect(email.deleteMailbox(owner, parent.id)).rejects.toBeInstanceOf(
      MailboxNotEmptyError,
    );
  });

  it('puts back in the inbox a message filed while its folder was being deleted', async () => {
    const owner = context('Croisée');
    const { id } = await email.createMailbox(owner, 'Projet');
    const message = await append(owner, 'inbox', rawMessage(['Subject: s', 'From: x@autre.test']));
    await email.updateMessage(owner, message, { mailboxId: id });
    // Stalwart a vu le dossier vide et dit l'avoir supprimé ; le message, lui, vient d'y arriver.
    const racing = createEmailModule({
      mail: {
        ...f.mail,
        jmap: (ctx, scope, using, calls, options) =>
          JSON.stringify(calls).includes('"destroy":')
            ? Promise.resolve({
                methodResponses: [['Mailbox/set', { destroyed: [id] }, 's']],
              })
            : f.mail.jmap(ctx, scope, using, calls, options),
        uploadBlob: f.mail.uploadBlob.bind(f.mail),
        downloadBlob: f.mail.downloadBlob.bind(f.mail),
        listIdentities: f.mail.listIdentities.bind(f.mail),
      },
      ...CONTENT,
    });
    await racing.deleteMailbox(owner, id);
    expect((await email.getMessage(owner, message)).mailboxId).toBe((await box(owner, 'inbox')).id);
    // Rangé aussi ailleurs : il y reste, sans revenir dans la boîte de réception.
    const other = (await box(owner, 'archive')).id;
    await email.updateMessage(owner, message, { mailboxIds: [id, other] });
    await racing.deleteMailbox(owner, id);
    expect((await email.getMessage(owner, message)).mailboxIds).toEqual([other]);
  });

  it('files a message being marked as read at the same moment, and keeps both changes', async () => {
    const owner = context('Rapide');
    const archive = (await box(owner, 'archive')).id;
    // Plusieurs messages : le chevauchement des deux écritures n'est pas assuré à chaque fois.
    for (let round = 0; round < 40; round += 1) {
      const raw = rawMessage([`Subject: ${String(round)}`, 'From: x@autre.test']);
      const id = await append(owner, 'inbox', raw);
      await Promise.all([
        email.updateMessage(owner, id, { seen: true }),
        email.updateMessage(owner, id, { mailboxId: archive, flagged: true }),
        email.updateMessage(owner, id, { mailboxId: archive }),
        email.updateMessage(owner, id, { mailboxId: archive }),
      ]);
      const { mailboxIds, seen, flagged } = await email.getMessage(owner, id);
      expect({ mailboxIds, seen, flagged }).toEqual({
        mailboxIds: [archive],
        seen: true,
        flagged: true,
      });
    }
  });

  it('creates one folder out of two simultaneous requests, and says so to the other', async () => {
    const owner = context('Pressée');
    await email.listMailboxes(owner);
    const results = await Promise.allSettled([
      email.createMailbox(owner, 'Double'),
      email.createMailbox(owner, 'Double'),
    ]);
    const refused = results.filter((r) => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason).toBeInstanceOf(MailboxNameTakenError);
  });

  it('says when no more folder can be created', async () => {
    const owner = context('Collectionneuse');
    await email.listMailboxes(owner);
    for (let i = 0; i < 6; i++) {
      const create = Object.fromEntries(
        Array.from({ length: 50 }, (_, n) => [`c${String(n)}`, { name: `d${String(i * 50 + n)}` }]),
      );
      await jmap(owner, 'Mailbox/set', { create });
    }
    await expect(email.createMailbox(owner, 'De trop')).rejects.toBeInstanceOf(MailboxLimitError);
  });
});

describe('recherche, filtres et suivi', () => {
  const inboxOf = async (ctx: EmailContext) => (await box(ctx, 'inbox')).id;
  const subjects = async (ctx: EmailContext, q: Parameters<EmailApi['listMessages']>[1]) =>
    (await email.listMessages(ctx, q)).items.map((m) => m.subject).sort();

  /** L'index de recherche suit l'écriture de peu. */
  async function eventually(check: () => Promise<void>) {
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        await check();
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  it('finds by sender, subject or text, in one folder or in all but trash and junk', async () => {
    const reader = context('Chercheuse');
    const add = (role: string, subject: string, from: string, body: string) =>
      append(reader, role, rawMessage([`Subject: ${subject}`, `From: ${from}`], body));
    await add('inbox', 'Devis', 'Paul Durand <paul@autre.test>', 'Toiture en ardoise.');
    await add('archive', 'Ardoise', 'x@autre.test', 'Rien.');
    await add('inbox', 'Repas', 'x@autre.test', 'Samedi midi.');
    await add('trash', 'Vieille ardoise', 'x@autre.test', 'Rien.');
    await add('junk', 'Ardoise gratuite', 'x@autre.test', 'Rien.');
    // Indexés tous les deux, et trouvés quand on cherche dans leur dossier : absents ailleurs par choix.
    for (const [role, subject] of [
      ['trash', 'Vieille ardoise'],
      ['junk', 'Ardoise gratuite'],
    ] as const) {
      const mailboxId = (await box(reader, role)).id;
      await eventually(async () => {
        expect(await subjects(reader, { q: 'ardoise', mailboxId })).toEqual([subject]);
      });
    }
    await eventually(async () => {
      expect(await subjects(reader, { q: 'ardoise' })).toEqual(['Ardoise', 'Devis']);
    });
    expect(await subjects(reader, { q: 'durand' })).toEqual(['Devis']);
    expect(await subjects(reader, { q: 'paul toiture' })).toEqual(['Devis']);
    expect(await subjects(reader, { q: 'ardoise', mailboxId: await inboxOf(reader) })).toEqual([
      'Devis',
    ]);
    expect(await subjects(reader, { q: 'introuvable' })).toEqual([]);
    // Chaque résultat dit dans quel dossier il est vraiment.
    const [found] = (await email.listMessages(reader, { q: 'gratuite ardoise' })).items;
    expect(found).toBeUndefined();
    const [archived] = (await email.listMessages(reader, { q: 'ardoise rien' })).items;
    expect(archived?.mailboxId).toBe((await box(reader, 'archive')).id);
  });

  it('never destroys from the trash a message still visible elsewhere', async () => {
    const reader = context('Dédoublée');
    const id = await append(reader, 'inbox', rawMessage(['Subject: copie', 'From: x@autre.test']));
    const inbox = await inboxOf(reader);
    const trash = (await box(reader, 'trash')).id;
    // Copie IMAP vers la Corbeille : le même message dans les deux dossiers.
    const both = { update: { [id]: { mailboxIds: { [trash]: true, [inbox]: true } } } };
    await jmap(reader, 'Email/set', both);
    await email.deleteMessage(reader, id, { permanent: true });
    expect((await list(reader, 'inbox')).map((m) => m.id)).toEqual([id]);
    expect(await list(reader, 'trash')).toEqual([]);
    // Et depuis la boîte de réception, il part vraiment à la Corbeille.
    await jmap(reader, 'Email/set', both);
    await email.deleteMessage(reader, id);
    expect(await list(reader, 'inbox')).toEqual([]);
    expect((await list(reader, 'trash')).map((m) => m.id)).toEqual([id]);
  });

  it('skips no unread message when a whole page has been read meanwhile', async () => {
    const reader = context('Rapide');
    const mailboxId = await inboxOf(reader);
    for (let i = 0; i < 8; i++) {
      const at = `2026-01-01T00:00:0${String(i)}Z`;
      await append(reader, 'inbox', rawMessage([`Subject: n${String(i)}`]), {}, at);
    }
    const paged = createEmailModule({ mail: f.mail, ...CONTENT, pageSize: 3 });
    const query = { mailboxId, filters: ['unread'] } as const;
    const first = await paged.listMessages(reader, query);
    expect(first.items.map((m) => m.subject)).toEqual(['n7', 'n6', 'n5']);
    for (const { id } of first.items) await email.updateMessage(reader, id, { seen: true });
    const second = await paged.listMessages(reader, { ...query, cursor: first.next ?? '' });
    expect(second.items.map((m) => m.subject)).toEqual(['n4', 'n3', 'n2']);
    const third = await paged.listMessages(reader, { ...query, cursor: second.next ?? '' });
    expect(third.items.map((m) => m.subject)).toEqual(['n1', 'n0']);
    expect(third.next).toBeNull();
    // Le curseur d'une liste ne sert pas à une autre.
    await expect(
      paged.listMessages(reader, { mailboxId, cursor: first.next ?? '' }),
    ).rejects.toMatchObject({ name: 'InvalidCursorError' });
    for (const other of [
      ...[{ q: 'x' }, { from: 'x' }, { to: 'x' }],
      ...[{ since: '2020-01-01T00:00:00Z' }, { before: '2030-01-01T00:00:00Z' }],
    ]) {
      await expect(
        paged.listMessages(reader, { ...query, ...other, cursor: first.next ?? '' }),
        JSON.stringify(other),
      ).rejects.toMatchObject({ name: 'InvalidCursorError' });
    }
  });

  it('finds French words, whatever their ending', async () => {
    const reader = context('Francophone');
    await append(
      reader,
      'inbox',
      rawMessage(
        ['Subject: Point', 'From: x@autre.test', 'Content-Type: text/plain; charset=utf-8'],
        'Bonjour, voici les nouvelles du développement : la prochaine réunion est prévue jeudi avec toute l’équipe, dans la grande salle.',
      ),
    );
    // Stalwart racinise le message selon sa langue, et la recherche selon la langue par défaut.
    for (const q of ['développement', 'développements', 'nouvelles', 'réunions']) {
      await eventually(async () => {
        expect(await subjects(reader, { q }), q).toEqual(['Point']);
      });
    }
  });

  it('pages through the results of a search', async () => {
    const reader = context('Patiente');
    for (let i = 0; i < 5; i++) {
      await append(
        reader,
        'inbox',
        rawMessage([`Subject: lot${String(i)}`, 'From: x@autre.test'], 'cerise'),
      );
    }
    const paged = createEmailModule({ mail: f.mail, ...CONTENT, pageSize: 2 });
    await eventually(async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await paged.listMessages(reader, {
          q: 'cerise',
          ...(cursor === undefined ? {} : { cursor }),
        });
        seen.push(...page.items.map((m) => m.subject));
        cursor = page.next ?? undefined;
      } while (cursor !== undefined);
      expect(seen.sort()).toEqual(['lot0', 'lot1', 'lot2', 'lot3', 'lot4']);
    });
  });

  it('finds by sender, by recipient and by date, together (D-130)', async () => {
    const reader = context('Chercheuse');
    const add = (subject: string, headers: string[], at: string, role = 'inbox') =>
      append(reader, role, rawMessage([`Subject: ${subject}`, ...headers]), {}, at);
    const bobby = 'Bob Ferrand <bob.ferrand@un.test>';
    await add(
      'a',
      ['From: Chloé Dupont <c.dupont@loin.test>', `To: ${bobby}`],
      '2026-03-01T10:00:00Z',
    );
    await add(
      'b',
      ['From: Zed <zed@autre.test>', 'To: x@un.test', `Cc: ${bobby}`],
      '2026-03-02T10:00:00Z',
    );
    await add(
      'c',
      ['From: Dupont <info@pres.test>', `Bcc: ${bobby}`],
      '2026-03-03T10:00:00Z',
      'archive',
    );
    await add(
      'd',
      ['From: Dupont <info@pres.test>', `To: ${bobby}`],
      '2026-03-03T10:00:00Z',
      'trash',
    );
    const mailboxId = await inboxOf(reader);
    // Un nom, une adresse, un domaine ; un destinataire en copie, même cachée.
    await eventually(async () => {
      expect(await subjects(reader, { from: 'dupont' })).toEqual(['a', 'c']);
      expect(await subjects(reader, { to: 'ferrand' })).toEqual(['a', 'b', 'c']);
    });
    expect(await subjects(reader, { from: 'chloé' })).toEqual(['a']);
    // Stalwart garde les accents et les mots entiers : l'écran le dit, et propose les contacts.
    expect(await subjects(reader, { from: 'chloe' })).toEqual([]);
    expect(await subjects(reader, { from: 'dup' })).toEqual([]);
    expect(await subjects(reader, { from: 'c.dupont@loin.test' })).toEqual(['a']);
    expect(await subjects(reader, { from: 'pres.test' })).toEqual(['c']);
    expect(await subjects(reader, { from: 'ferrand' })).toEqual([]);
    expect(await subjects(reader, { from: 'dupont', to: 'ferrand', mailboxId })).toEqual(['a']);
    // Le début est compris, la fin non.
    const second = '2026-03-02T10:00:00Z';
    expect(await subjects(reader, { since: second })).toEqual(['b', 'c']);
    expect(await subjects(reader, { before: second })).toEqual(['a']);
    expect(await subjects(reader, { to: 'ferrand', since: second, mailboxId })).toEqual(['b']);
  });

  it('keeps only unread, followed or attached messages', async () => {
    const reader = context('Trieuse');
    const mailboxId = await inboxOf(reader);
    const plain = (subject: string, keywords = {}) =>
      append(reader, 'inbox', rawMessage([`Subject: ${subject}`, 'From: x@autre.test']), keywords);
    await plain('lu', { $seen: true });
    await plain('non lu');
    const followed = await plain('suivi', { $seen: true });
    await append(
      reader,
      'inbox',
      rawMessage(
        ['Subject: pièce', 'From: x@autre.test', 'Content-Type: multipart/mixed; boundary=b'],
        '--b\n\nTexte.\n--b\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=a.pdf\n\nabc\n--b--',
      ),
      { $seen: true },
    );
    await email.updateMessage(reader, followed, { flagged: true });
    expect((await email.getMessage(reader, followed)).flagged).toBe(true);
    expect(await subjects(reader, { mailboxId, filters: ['unread'] })).toEqual(['non lu']);
    expect(await subjects(reader, { mailboxId, filters: ['flagged'] })).toEqual(['suivi']);
    expect(await subjects(reader, { mailboxId, filters: ['attachment'] })).toEqual(['pièce']);
    // Ensemble, chacun compte ; et sans dossier, partout.
    expect(await subjects(reader, { mailboxId, filters: ['unread', 'flagged'] })).toEqual([]);
    await email.updateMessage(reader, followed, { seen: false });
    expect(await subjects(reader, { filters: ['flagged', 'unread'] })).toEqual(['suivi']);
    expect(await subjects(reader, { filters: ['unread'] })).toEqual(['non lu', 'suivi']);
    await email.updateMessage(reader, followed, { flagged: false });
    expect(await subjects(reader, { mailboxId, filters: ['flagged'] })).toEqual([]);
  });
});

describe('liste', () => {
  it('pages through a mailbox, newest first, without a gap when the last item leaves', async () => {
    const reader = context('Lectrice');
    for (let i = 0; i < 7; i++) {
      await append(
        reader,
        'inbox',
        rawMessage([`Subject: n${String(i)}`, 'From: x@autre.test']),
        {},
        `2026-01-01T00:00:0${String(i)}Z`,
      );
    }
    const { id: mailboxId } = await box(reader, 'inbox');
    const all = (await email.listMessages(reader, { mailboxId })).items.map((m) => m.id);
    expect(all).toHaveLength(7);

    const paged = createEmailModule({ mail: f.mail, ...CONTENT, pageSize: 3 });
    const first = await paged.listMessages(reader, { mailboxId });
    const second = await paged.listMessages(reader, { mailboxId, cursor: first.next ?? '' });
    const third = await paged.listMessages(reader, { mailboxId, cursor: second.next ?? '' });
    expect([...first.items, ...second.items, ...third.items].map((m) => m.id)).toEqual(all);
    expect(third.next).toBeNull();

    // Le dernier message de la page est parti : la suite reprend sans en sauter.
    await email.deleteMessage(reader, all[2] ?? '');
    const resumed = await paged.listMessages(reader, { mailboxId, cursor: first.next ?? '' });
    expect(resumed.items.map((m) => m.id)).toEqual(all.slice(3, 6));
  });

  it('refuses an unreadable cursor and an unknown mailbox', async () => {
    const { id: mailboxId } = await box(alice, 'inbox');
    await expect(email.listMessages(alice, { mailboxId, cursor: 'zz' })).rejects.toMatchObject({
      name: 'InvalidCursorError',
    });
    await expect(email.listMessages(alice, { mailboxId: 'zz' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('counts unread messages, marks and moves them', async () => {
    const reader = context('Lecteur');
    const id = await append(reader, 'inbox', rawMessage(['Subject: s', 'From: x@autre.test']));
    expect(await box(reader, 'inbox')).toMatchObject({ total: 1, unread: 1 });
    await email.updateMessage(reader, id, { seen: true });
    expect(await box(reader, 'inbox')).toMatchObject({ total: 1, unread: 0 });
    expect((await list(reader, 'inbox'))[0]?.seen).toBe(true);
    await email.updateMessage(reader, id, { seen: false });
    expect(await box(reader, 'inbox')).toMatchObject({ unread: 1 });

    for (const role of ['junk', 'archive']) {
      await email.updateMessage(reader, id, { mailboxId: (await box(reader, role)).id });
      expect((await list(reader, role)).map((m) => m.id)).toEqual([id]);
    }
    expect(await list(reader, 'junk')).toEqual([]);
    await expect(email.updateMessage(reader, id, { mailboxId: 'zz' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  describe('un message dans plusieurs dossiers (D-106)', () => {
    /** Message rangé dans la boîte de réception et dans deux dossiers, comme après un import. */
    async function filed(name: string) {
      const reader = context(name);
      const ids = {
        inbox: (await box(reader, 'inbox')).id,
        archive: (await box(reader, 'archive')).id,
        junk: (await box(reader, 'junk')).id,
        trash: (await box(reader, 'trash')).id,
        work: (await email.createMailbox(reader, 'Travail')).id,
        bills: (await email.createMailbox(reader, 'Factures')).id,
      };
      const id = await append(reader, 'inbox', rawMessage(['Subject: s', 'From: x@autre.test']));
      const put = (...boxes: string[]) =>
        jmap(reader, 'Email/set', {
          update: { [id]: { mailboxIds: Object.fromEntries(boxes.map((b) => [b, true])) } },
        });
      await put(ids.inbox, ids.work, ids.bills);
      const where = async () => (await email.getMessage(reader, id)).mailboxIds.toSorted();
      return { reader, id, ids, put, where };
    }

    it('lists every folder of a message', async () => {
      const { reader, id, ids, where } = await filed('Classée');
      const all = [ids.inbox, ids.work, ids.bills].toSorted();
      expect(await where()).toEqual(all);
      const { items } = await email.listMessages(reader, { mailboxId: ids.work });
      expect(items).toMatchObject([{ id, mailboxId: ids.work }]);
      expect(items[0]?.mailboxIds.toSorted()).toEqual(all);
    });

    it('moves it out of one folder only, and puts it back exactly', async () => {
      const { reader, id, ids, where } = await filed('Déplacée');
      await email.updateMessage(reader, id, { mailboxId: ids.archive, from: ids.inbox });
      expect(await where()).toEqual([ids.archive, ids.work, ids.bills].toSorted());
      // Déjà parti de là, sur un autre appareil : rien d'autre ne bouge.
      await email.updateMessage(reader, id, { mailboxId: ids.archive, from: ids.inbox });
      expect(await where()).toEqual([ids.archive, ids.work, ids.bills].toSorted());
      await email.updateMessage(reader, id, { mailboxIds: [ids.inbox, ids.work, ids.bills] });
      expect(await where()).toEqual([ids.inbox, ids.work, ids.bills].toSorted());
    });

    it('takes the whole message to the trash or junk, and out of them', async () => {
      const { reader, id, ids, put, where } = await filed('Jetée');
      await email.updateMessage(reader, id, { mailboxId: ids.trash, from: ids.work });
      expect(await where()).toEqual([ids.trash]);
      await put(ids.inbox, ids.work);
      await email.updateMessage(reader, id, { mailboxId: ids.junk, from: ids.inbox });
      expect(await where()).toEqual([ids.junk]);
      // Rangé d'ici pendant qu'un autre appareil le jetait : il ne reste pas aussi à la corbeille.
      await put(ids.trash);
      await email.updateMessage(reader, id, { mailboxId: ids.archive, from: ids.inbox });
      expect(await where()).toEqual([ids.archive]);
    });

    it('refuses an unknown folder, and never leaves a message without one', async () => {
      const { reader, id, ids, where } = await filed('Refusée');
      const before = await where();
      for (const changes of [
        { mailboxIds: [ids.work, 'zz'] },
        { mailboxIds: [] },
        { mailboxId: 'zz', from: ids.inbox },
      ]) {
        await expect(email.updateMessage(reader, id, changes)).rejects.toBeInstanceOf(
          NotFoundError,
        );
      }
      expect(await where()).toEqual(before);
    });

    it('empties the trash without destroying what is also filed elsewhere', async () => {
      const { reader, ids, put, where } = await filed('Vidée');
      await put(ids.trash, ids.work);
      const gone = await append(reader, 'trash', rawMessage(['Subject: t', 'From: x@autre.test']));
      await email.emptyMailbox(reader, ids.trash);
      expect(await list(reader, 'trash')).toEqual([]);
      expect(await where()).toEqual([ids.work]);
      await expect(email.getMessage(reader, gone)).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  it('deletes towards the trash, then for good; empties the trash and junk only', async () => {
    const reader = context('Rangeuse');
    const add = () => append(reader, 'inbox', rawMessage(['Subject: s', 'From: x@autre.test']));
    const id = await add();
    await email.deleteMessage(reader, id);
    expect((await list(reader, 'trash')).map((m) => m.id)).toEqual([id]);
    // Demande répétée (réponse perdue, autre appareil) : rien n'est détruit sans l'avoir dit.
    await email.deleteMessage(reader, id);
    expect((await list(reader, 'trash')).map((m) => m.id)).toEqual([id]);
    await email.deleteMessage(reader, id, { permanent: true });
    expect(await list(reader, 'trash')).toEqual([]);
    await expect(email.getMessage(reader, id)).rejects.toBeInstanceOf(NotFoundError);

    // Ressorti de la corbeille ailleurs : il y retourne, il n'est pas détruit.
    const restored = await add();
    await email.deleteMessage(reader, restored, { permanent: true });
    expect((await list(reader, 'trash')).map((m) => m.id)).toEqual([restored]);

    const others = [await add(), await add()];
    const kept = await add();
    for (const other of others) await email.deleteMessage(reader, other);
    await email.emptyMailbox(reader, (await box(reader, 'trash')).id);
    expect(await list(reader, 'trash')).toEqual([]);
    const inbox = (await box(reader, 'inbox')).id;
    await expect(email.emptyMailbox(reader, inbox)).rejects.toBeInstanceOf(
      MailboxNotEmptiableError,
    );
    expect((await list(reader, 'inbox')).map((m) => m.id)).toEqual([kept]);
  });
});

describe('lecture', () => {
  it('reads the text of a message, and tells when an HTML version exists', async () => {
    const id = await append(
      alice,
      'inbox',
      rawMessage(
        [
          'From: =?utf-8?Q?H=C3=A9l=C3=A8ne?= <helene@autre.test>',
          'To: alice@un.test',
          'Subject: =?utf-8?Q?=C3=A9t=C3=A9?=',
          'Content-Type: multipart/alternative; boundary=b',
        ],
        '--b\nContent-Type: text/plain; charset=utf-8\n\nBonjour é\n--b\nContent-Type: text/html\n\n<p>Bonjour</p>\n--b--\n',
      ),
    );
    expect(await email.getMessage(alice, id)).toMatchObject({
      id,
      from: [{ name: 'Hélène', email: 'helene@autre.test' }],
      subject: 'été',
      text: 'Bonjour é',
      hasHtml: true,
      draft: false,
      seen: false,
      attachments: [],
    });
  });
});

describe('brouillons', () => {
  it('saves a draft from the chosen identity; saving again leaves a single one', async () => {
    const subject = unique('brouillon');
    const contact = (await email.listIdentities(alice)).find((i) => i.email === 'contact@un.test');
    const first = await email.createDraft(
      alice,
      draft({ identityId: contact?.id, to: to('bob@un.test'), subject, text: 'un' }),
    );
    expect(first).toMatchObject({
      draft: true,
      from: [{ name: 'Alice Martin', email: 'contact@un.test' }],
      text: 'un',
    });
    const second = await email.updateDraft(
      alice,
      first.id,
      draft({ identityId: contact?.id, to: to('bob@un.test'), subject, text: 'deux' }),
    );
    expect(second.text).toBe('deux');
    const mine = (await list(alice, 'drafts')).filter((m) => m.subject === subject);
    expect(mine.map((m) => m.id)).toEqual([second.id]);
    await expect(email.updateDraft(alice, first.id, draft({}))).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('keeps the formatting of a draft, and sends the same words as plain text', async () => {
    const subject = unique('en forme');
    const html = '<div>Un <strong>gras</strong></div><ul><li><div>un</div></li></ul>';
    const saved = await email.createDraft(
      alice,
      draft({ to: to('bob@un.test'), subject, html: `${html}<img src=x onerror=alert(1)>` }),
    );
    expect(saved).toMatchObject({ hasHtml: true, text: 'Un gras\n- un' });
    expect(await email.getDraft(alice, saved.id)).toMatchObject({
      ...{ from: 'alice@un.test', subject, html, text: 'Un gras\n- un', simplified: false },
    });
    await email.sendDraft(alice, saved.id);
    expect(await received(bob, 'inbox', subject)).toMatchObject({
      hasHtml: true,
      text: 'Un gras\n- un',
    });
  });

  it('sends plain text when nothing is formatted', async () => {
    const saved = await email.createDraft(
      alice,
      draft({ html: '<div>Bonjour</div><div></div><blockquote><div>cité</div></blockquote>' }),
    );
    expect(saved).toMatchObject({ hasHtml: false, text: 'Bonjour\n\n> cité' });
    expect(await email.getDraft(alice, saved.id)).toMatchObject({ html: null, simplified: false });
  });

  it('refuses a text and a formatted text that could disagree', async () => {
    await expect(
      email.createDraft(alice, draft({ text: 'oui', html: '<div>non</div>' })),
    ).rejects.toThrow();
  });

  it('dates an old formatted draft of its own at sending, and leaves a richer one as it is', async () => {
    const old = (subject: string, body: string) =>
      append(
        alice,
        'drafts',
        rawMessage(
          [
            `Subject: ${subject}`,
            'From: alice@un.test',
            'To: bob@un.test',
            'Date: Tue, 03 Mar 2026 09:30:00 +0100',
            'Content-Type: text/html; charset=utf-8',
          ],
          body,
        ),
        { $draft: true },
      );
    const mine = unique('à moi');
    await email.sendDraft(alice, await old(mine, '<div><strong>a</strong></div>'));
    const fresh = await received(bob, 'inbox', mine);
    expect(Date.parse(fresh.date)).toBeGreaterThan(Date.now() - 60_000);
    expect(fresh.hasHtml).toBe(true);

    const rich = unique('riche');
    const id = await old(rich, '<h1>Titre</h1><p style="color:red">rouge</p>');
    expect(await email.getDraft(alice, id)).toMatchObject({ simplified: true });
    await email.sendDraft(alice, id);
    expect((await received(bob, 'inbox', rich)).date).toContain('2026-03-03');

    // Illisible ici et sans texte simple : refusé, car un éditeur vide remplacerait tout à la première frappe.
    const heavy = unique('lourd');
    const deep = await old(heavy, `${'<blockquote>'.repeat(200)}précieux`);
    await expect(email.getDraft(alice, deep)).rejects.toBeInstanceOf(TextTooLongError);
    await email.sendDraft(alice, deep);
    expect((await received(bob, 'inbox', heavy)).hasHtml).toBe(true);
  });

  it('never rewrites or sends a message that is not a draft', async () => {
    const id = await append(alice, 'inbox', rawMessage(['Subject: reçu', 'From: x@autre.test']));
    await expect(email.updateDraft(alice, id, draft({}))).rejects.toBeInstanceOf(NotDraftError);
    await expect(email.sendDraft(alice, id)).rejects.toBeInstanceOf(NotDraftError);
    expect((await email.getMessage(alice, id)).subject).toBe('reçu');
  });

  it('needs an address', async () => {
    await expect(email.createDraft(context('Sans adresse'), draft({}))).rejects.toBeInstanceOf(
      MailNotAvailableError,
    );
  });
});

describe('envoi', () => {
  it('sends from the identity, keeps a copy in Sent and no draft; hides Bcc', async () => {
    const subject = unique('envoi');
    const contact = (await email.listIdentities(alice)).find((i) => i.email === 'contact@un.test');
    const result = await send(alice, {
      identityId: contact?.id,
      to: to('bob@un.test'),
      bcc: to('alice@un.test'),
      subject,
      text: 'Bonjour é\nà bientôt',
    });
    expect(result.refused).toEqual([]);
    const got = await received(bob, 'inbox', subject);
    expect(got).toMatchObject({
      from: [{ name: 'Alice Martin', email: 'contact@un.test' }],
      to: [{ email: 'bob@un.test' }],
      bcc: [],
      text: 'Bonjour é\nà bientôt',
    });
    const copy = await received(alice, 'sent', subject);
    expect(copy).toMatchObject({ draft: false, seen: true, bcc: [{ email: 'alice@un.test' }] });
    expect((await list(alice, 'drafts')).some((m) => m.subject === subject)).toBe(false);
    // L'identifiant du message ne montre pas le domaine technique des comptes.
    const raw = await source(bob, got.id);
    expect(raw).toMatch(/^Message-ID: <[^>]+@un\.test>/m);
    expect(raw).not.toContain(alice.userId);
  });

  it('refuses an identity that is not one’s own', async () => {
    const [foreign] = await email.listIdentities(bob);
    const hidden = `${alice.userId}@${f.stalwart.technicalDomain}`;
    expect((await email.listIdentities(alice)).map((i) => i.email)).not.toContain(hidden);
    await expect(
      email.createDraft(alice, draft({ identityId: `${foreign?.id ?? ''}zz` })),
    ).rejects.toBeInstanceOf(ForbiddenSenderError);
    // Brouillon posé par un client IMAP avec l'adresse d'un autre.
    for (const from of ['bob@un.test', hidden, 'alice@un.test, bob@un.test']) {
      const id = await append(
        alice,
        'drafts',
        rawMessage([`From: ${from}`, 'To: bob@un.test', 'Subject: usurpé']),
        { $draft: true },
      );
      await expect(email.sendDraft(alice, id), from).rejects.toBeInstanceOf(ForbiddenSenderError);
    }
  });

  it('sends once when asked twice at the same time', async () => {
    const subject = unique('double');
    const { id } = await email.createDraft(alice, draft({ to: to('bob@un.test'), subject }));
    const results = await Promise.allSettled([
      email.sendDraft(alice, id),
      email.sendDraft(alice, id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await received(bob, 'inbox', subject);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await list(bob, 'inbox')).filter((m) => m.subject === subject)).toHaveLength(1);
  });

  it('tells a message already sent from a deleted one', async () => {
    const input = draft({ to: to('bob@un.test'), subject: unique('déjà parti') });
    const { id } = await email.createDraft(alice, input);
    await email.sendDraft(alice, id);
    await expect(email.updateDraft(alice, id, input)).rejects.toBeInstanceOf(NotDraftError);
    await expect(email.sendDraft(alice, id)).rejects.toBeInstanceOf(NotDraftError);
  });

  it('keeps the draft when there is no recipient, or when none is accepted', async () => {
    const empty = await email.createDraft(alice, draft({ subject: unique('vide') }));
    await expect(email.sendDraft(alice, empty.id)).rejects.toBeInstanceOf(NoRecipientError);
    const subject = unique('inconnu');
    const lost = await email.createDraft(alice, draft({ to: to('personne@un.test'), subject }));
    await expect(email.sendDraft(alice, lost.id)).rejects.toBeInstanceOf(RecipientsRefusedError);
    expect((await email.getMessage(alice, lost.id)).draft).toBe(true);
    expect((await list(alice, 'drafts')).some((m) => m.subject === subject)).toBe(true);
    expect((await list(alice, 'sent')).some((m) => m.subject === subject)).toBe(false);
  });

  it('tells which recipients were refused when the others got the message', async () => {
    const subject = unique('partiel');
    const result = await send(alice, { to: to('bob@un.test', 'personne@un.test'), subject });
    expect(result.refused).toEqual([{ email: 'personne@un.test', reason: 'unknown' }]);
    await received(bob, 'inbox', subject);
  });
});

describe('réponse et transfert', () => {
  it('answers in the same thread', async () => {
    const subject = unique('fil');
    const id = await append(
      alice,
      'inbox',
      rawMessage([
        'From: Bob <bob@un.test>',
        'To: alice@un.test, dan@autre.test',
        `Subject: ${subject}`,
        'Message-ID: <parent@autre.test>',
        'References: <racine@autre.test>',
      ]),
    );
    const prepared = await email.prepareReply(alice, id, { all: true, timeZone: 'UTC' });
    expect(prepared.to.map((a) => a.email)).toEqual(['bob@un.test']);
    expect(prepared.cc.map((a) => a.email)).toEqual(['dan@autre.test']);
    expect(prepared.text).toContain('> Bonjour.');

    const saved = await email.createDraft(alice, { ...prepared, cc: [] });
    // Enregistrer de nouveau sans redire le parent garde le fil.
    const again = await email.updateDraft(
      alice,
      saved.id,
      draft({ to: prepared.to, subject: prepared.subject, text: 'Oui.' }),
    );
    await email.sendDraft(alice, again.id);
    const got = await received(bob, 'inbox', `Re: ${subject}`);
    const raw = (await source(bob, got.id)).replace(/\r\n[ \t]+/g, ' ');
    expect(raw).toMatch(/^In-Reply-To: <parent@autre\.test>\r$/m);
    expect(raw).toMatch(/^References: <racine@autre\.test> <parent@autre\.test>\r$/m);
  });

  it('marks the original as answered once the reply is gone', async () => {
    const subject = unique('question');
    await send(bob, { to: to('alice@un.test'), subject, text: 'Alors ?' });
    const original = await received(alice, 'inbox', subject);
    expect(original.answered).toBe(false);
    const reply = await email.prepareReply(alice, original.id, { all: false, timeZone: 'UTC' });
    const saved = await email.createDraft(alice, draft({ ...reply, text: 'Oui.' }));
    expect((await email.getMessage(alice, original.id)).answered).toBe(false);
    await email.sendDraft(alice, saved.id);
    expect((await email.getMessage(alice, original.id)).answered).toBe(true);
    expect((await list(alice, 'inbox')).find((m) => m.id === original.id)?.answered).toBe(true);
  });

  it('forwards the attachments, byte for byte', async () => {
    const file = randomBytes(300_000);
    const { blobId } = await email.uploadAttachment(alice, streamOf(file));
    const subject = unique('pièce');
    await send(alice, {
      to: to('bob@un.test'),
      subject,
      attachments: [{ blobId, name: 'été 2026.bin', type: 'application/octet-stream' }],
    });
    const got = await received(bob, 'inbox', subject);
    expect(got.attachments).toMatchObject([{ name: 'été 2026.bin', size: file.length }]);
    expect(await digest(bob, got.attachments[0]?.blobId)).toBe(sha256(file));

    const forwarded = await email.prepareForward(bob, got.id, { timeZone: 'UTC' });
    await send(bob, { ...forwarded, to: to('alice@un.test') });
    const back = await received(alice, 'inbox', `Fwd: ${subject}`);
    expect(back.attachments).toMatchObject([{ name: 'été 2026.bin' }]);
    expect(await digest(alice, back.attachments[0]?.blobId)).toBe(sha256(file));
  });
});

describe('taille (mailMaxMessageMb)', () => {
  it('stops an attachment and refuses a message past the limit, leaving the old draft', async () => {
    const small = { ...alice, maxMessageBytes: MIB };
    await expect(
      email.uploadAttachment(small, streamOf(randomBytes(MIB + 1))),
    ).rejects.toBeInstanceOf(MessageTooLargeError);

    // Deux pièces admises une à une, trop lourdes ensemble.
    const half = await email.uploadAttachment(small, streamOf(randomBytes(400_000)));
    const part = { blobId: half.blobId, name: 'a.bin', type: 'application/octet-stream' };
    const subject = unique('gros');
    const saved = await email.createDraft(
      small,
      draft({ to: to('bob@un.test'), subject, attachments: [part] }),
    );
    await expect(
      email.updateDraft(small, saved.id, draft({ subject, attachments: [part, part] })),
    ).rejects.toBeInstanceOf(MessageTooLargeError);
    const mine = (await list(alice, 'drafts')).filter((m) => m.subject === subject);
    expect(mine.map((m) => m.id)).toEqual([saved.id]);

    // Le droit d'usage a baissé depuis l'enregistrement : vérifié de nouveau à l'envoi.
    await expect(
      email.sendDraft({ ...alice, maxMessageBytes: 100_000 }, saved.id),
    ).rejects.toBeInstanceOf(MessageTooLargeError);
  });
});

function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new Response(new Uint8Array(bytes)).body ?? new ReadableStream();
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function digest(ctx: EmailContext, blobId = ''): Promise<string> {
  const { body } = await f.mail.downloadBlob(ctx, 'mail', blobId);
  return sha256(new Uint8Array(await new Response(body).arrayBuffer()));
}

async function source(ctx: EmailContext, id: string): Promise<string> {
  const { methodResponses } = await f.mail.jmap(
    ctx,
    'mail',
    [CAPABILITIES.core, CAPABILITIES.mail],
    [['Email/get', { ids: [id], properties: ['blobId'] }, 'g']],
  );
  const [, result] = methodResponses[0] as [string, { list: { blobId: string }[] }];
  const { body } = await f.mail.downloadBlob(ctx, 'mail', result.list[0]?.blobId ?? '');
  return new Response(body).text();
}
