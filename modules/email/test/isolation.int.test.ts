// Isolation du webmail : Bob (autre tenant) et Carol (même tenant) reçoivent la même erreur pour un
// objet d'Alice que pour un identifiant inexistant, et rien ne change chez Alice.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { NotFoundError } from '@newgate/module-mail';
import { createEmailModule, type EmailApi, type EmailContext } from '../src/index.ts';
import { CONTENT, type EmailFixture, startEmailFixture } from './support.ts';

let f: EmailFixture;
let email: EmailApi;
let alice: EmailContext;
let others: EmailContext[];

const empty = { to: [], cc: [], bcc: [], subject: '', text: '', attachments: [] };

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({ mail: f.mail, ...CONTENT });
  const context = (user: ReturnType<EmailFixture['user']>): EmailContext => ({
    ...user,
    displayName: 'x',
    locale: 'fr',
    maxMessageBytes: 2 ** 20,
  });
  alice = context(f.user());
  others = [context(f.user()), context(f.user(alice.tenantId))];
  await f.addresses([
    [alice, ['alice']],
    ...others.map((ctx, i) => [ctx, [`autre${String(i)}`]] as const),
  ]);
}, 300_000);

afterAll(async () => {
  await f.close();
});

it('gives nothing of Alice to Bob nor to Carol', async () => {
  const upload = await email.uploadAttachment(
    alice,
    new Response(new Uint8Array([1, 2, 3])).body ?? new ReadableStream(),
  );
  const attachment = { blobId: upload.blobId, name: 'a.bin', type: 'application/octet-stream' };
  // Assez de messages pour que l'identifiant visé n'existe chez personne d'autre.
  let draft = await email.createDraft(alice, { ...empty, subject: 'privé' });
  for (let i = 0; i < 5; i++) {
    draft = await email.updateDraft(alice, draft.id, {
      ...empty,
      subject: 'privé',
      attachments: [attachment],
    });
  }
  const before = await email.getMessage(alice, draft.id);
  const blobId = before.attachments[0]?.blobId ?? '';
  // Assez de dossiers pour que le dernier identifiant n'existe chez personne d'autre.
  let folder = await email.createMailbox(alice, 'Secret 0');
  for (let i = 1; i < 6; i++) folder = await email.createMailbox(alice, `Secret ${String(i)}`);

  // L'index suit l'écriture : Alice trouve son message avant qu'on le cherche chez les autres.
  await expect
    .poll(async () => (await email.listMessages(alice, { q: 'privé' })).items.length, {
      timeout: 20_000,
    })
    .toBe(1);

  for (const ctx of others) {
    const attempts: ((id: string) => Promise<unknown>)[] = [
      (id) => email.getMessage(ctx, id),
      (id) => email.updateMessage(ctx, id, { seen: false }),
      (id) => email.deleteMessage(ctx, id),
      (id) => email.updateDraft(ctx, id, empty),
      (id) => email.sendDraft(ctx, id),
      (id) => email.prepareReply(ctx, id, { all: true, timeZone: 'UTC' }),
      (id) => email.prepareForward(ctx, id, { timeZone: 'UTC' }),
      (id) => email.getDraft(ctx, id),
      (id) => email.createDraft(ctx, { ...empty, inReplyTo: id }),
    ];
    for (const attempt of attempts) {
      for (const id of [draft.id, 'zzzzzz']) {
        await expect(attempt(id), attempt.toString()).rejects.toBeInstanceOf(NotFoundError);
      }
    }
    for (const id of [folder.id, 'zzzzzz']) {
      for (const attempt of [
        () => email.listMessages(ctx, { mailboxId: id }),
        () => email.listMessages(ctx, { mailboxId: id, q: 'privé' }),
        () => email.renameMailbox(ctx, id, 'Pris'),
        () => email.deleteMailbox(ctx, id),
      ]) {
        await expect(attempt(), attempt.toString()).rejects.toBeInstanceOf(NotFoundError);
      }
    }
    expect((await email.listMessages(ctx, { q: 'privé' })).items).toEqual([]);
    for (const stolen of [blobId, upload.blobId, 'zzzzzz']) {
      await expect(
        email.createDraft(ctx, { ...empty, attachments: [{ ...attachment, blobId: stolen }] }),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.mail.downloadBlob(ctx, 'mail', stolen)).rejects.toBeInstanceOf(NotFoundError);
    }
    const drafts = (await email.listMailboxes(ctx)).find((m) => m.role === 'drafts');
    expect((await email.listMessages(ctx, { mailboxId: drafts?.id ?? '' })).items).toEqual([]);
  }
  expect((await email.listMailboxes(alice)).find((m) => m.id === folder.id)?.name).toBe('Secret 5');
  // Les adresses de contenu changent à chaque lecture : un ticket neuf chaque fois.
  const stable = (view: typeof before) => ({
    ...view,
    html: view.html !== null,
    attachments: view.attachments.map(({ url, previewUrl, ...part }) => ({
      ...part,
      urls: [typeof url, previewUrl === null],
    })),
  });
  expect(stable(await email.getMessage(alice, draft.id))).toEqual(stable(before));
});
