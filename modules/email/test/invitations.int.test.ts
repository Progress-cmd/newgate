// Invitations reçues, contre un vrai Stalwart (D-110) : ce que la carte lit, et la réponse qui part.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { CAPABILITIES, NotFoundError } from '@newgate/module-mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEmailModule,
  type EmailApi,
  type EmailContext,
  InvitationNotAnswerableError,
  RecipientsRefusedError,
} from '../src/index.ts';
import { CONTENT, type EmailFixture, startEmailFixture } from './support.ts';

let f: EmailFixture;
let email: EmailApi;
let alice: EmailContext;
let paul: EmailContext;
const context = (displayName: string): EmailContext => ({
  ...f.user(),
  displayName,
  locale: 'fr',
  maxMessageBytes: 5 * 2 ** 20,
});

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({ mail: f.mail, ...CONTENT });
  alice = context('Alice Petit');
  paul = context('Paul Martin');
  await f.addresses([
    [alice, ['contact', 'alice']],
    [paul, ['paul']],
  ]);
}, 300_000);
afterAll(async () => {
  await email.close();
  await f.close();
});

/** Fichier du corpus, dont l'organisateur devient Paul, un compte de cette instance. */
const corpus = (name = 'google') =>
  readFileSync(
    new URL(`../../../tools/compat/invitations/${name}-request.ics`, import.meta.url),
    'utf8',
  ).replaceAll(/paul@example\.org|zoe@example\.com|lina@example\.net/g, 'paul@un.test');

const boxId = async (ctx: EmailContext, role: string) =>
  (await email.listMailboxes(ctx)).find((m) => m.role === role)?.id ?? '';

const message = (ics: string, type = 'text/calendar; charset=UTF-8; method=REQUEST') =>
  [
    'From: Paul Martin <paul@un.test>',
    'To: <alice@un.test>',
    `Message-ID: <${randomUUID()}@un.test>`,
    'Subject: Invitation',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=m',
    '',
    '--m',
    'Content-Type: multipart/alternative; boundary=a',
    '',
    '--a',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    'Vous êtes invitée.',
    '--a',
    `Content-Type: ${type}`,
    'Content-Transfer-Encoding: base64',
    '',
    ...(Buffer.from(ics)
      .toString('base64')
      .match(/.{1,76}/g) ?? []),
    '--a--',
    '--m--',
    '',
  ].join('\r\n');

async function append(ctx: EmailContext, raw: string, role = 'inbox') {
  const { blobId } = await f.mail.uploadBlob(
    ctx,
    'mail',
    new Response(raw).body ?? new ReadableStream(),
    'message/rfc822',
    4 * 2 ** 20,
  );
  const mailboxIds = { [await boxId(ctx, role)]: true };
  const { methodResponses } = await f.mail.jmap(
    ctx,
    'mail',
    [CAPABILITIES.core, CAPABILITIES.mail],
    [['Email/import', { emails: { i: { blobId, mailboxIds } } }, 'i']],
  );
  const [, result] = methodResponses[0] as [string, { created?: { i?: { id: string } } }];
  return result.created?.i?.id ?? '';
}
const list = async (ctx: EmailContext, role: string) =>
  (await email.listMessages(ctx, { mailboxId: await boxId(ctx, role) })).items;

describe('getInvitation', () => {
  it('gives the file, who gets the answer, and from which address', async () => {
    for (const [name, organizer] of [
      ['google', 'Paul Martin'],
      ['outlook', 'Durand, Zoé'],
      ['apple', 'Lina Roy'],
    ] as const) {
      const id = await append(alice, message(corpus(name)));
      expect(await email.getInvitation(alice, id), name).toEqual({
        ics: corpus(name),
        organizer: { name: organizer, email: 'paul@un.test' },
        answerAs: 'alice@un.test',
        answer: null,
      });
    }
  });

  it('reads a file attached alone, and one that is not in UTF-8', async () => {
    const latin = message('', 'text/calendar; charset=ISO-8859-1; method=REQUEST').replace(
      'base64\r\n\r\n',
      `base64\r\n\r\n${Buffer.from(corpus(), 'latin1').toString('base64')}\r\n`,
    );
    const read = await email.getInvitation(alice, await append(alice, latin));
    expect(read?.ics).toContain('SUMMARY:Réunion de chantier');
    const file = await append(alice, message(corpus(), 'application/ics; name=invite.ics'));
    expect((await email.getInvitation(alice, file))?.answerAs).toBe('alice@un.test');
  });

  it('answers for nobody when the invitation is for someone else', async () => {
    const ics = corpus().replaceAll('alice@un.test', 'autre@un.test');
    const id = await append(alice, message(ics));
    expect(await email.getInvitation(alice, id)).toMatchObject({
      organizer: { email: 'paul@un.test' },
      answerAs: null,
    });
    await expect(email.answerInvitation(alice, id, 'accepted')).rejects.toBeInstanceOf(
      InvitationNotAnswerableError,
    );
  });

  it('shows nothing in junk, for a message without a file, or for one too big', async () => {
    const junk = await append(alice, message(corpus()), 'junk');
    const big = await append(alice, message(`${corpus()}${'X-A:b\r\n'.repeat(200_000)}`));
    const none = await append(alice, message('x', 'text/x-notes'));
    for (const id of [junk, big, none]) {
      expect(await email.getInvitation(alice, id)).toBeNull();
      await expect(email.answerInvitation(alice, id, 'accepted')).rejects.toBeInstanceOf(
        InvitationNotAnswerableError,
      );
    }
    expect(await list(paul, 'inbox')).toEqual([]);
  });

  it('does not open the message of another account', async () => {
    const id = await append(alice, message(corpus()));
    const other = context('Autre');
    await expect(email.getInvitation(other, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(email.answerInvitation(other, id, 'accepted')).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('answerInvitation', () => {
  it('sends the organizer one answer, from the invited address, and lets change one’s mind', async () => {
    const id = await append(alice, message(corpus()));
    await email.answerInvitation(alice, id, 'accepted');
    // Rejouée (double clic, réponse perdue) : rien de plus ne part.
    await email.answerInvitation(alice, id, 'accepted');
    expect((await email.getInvitation(alice, id))?.answer).toBe('accepted');
    await email.answerInvitation(alice, id, 'declined');
    expect((await email.getInvitation(alice, id))?.answer).toBe('declined');

    await expect.poll(async () => (await list(paul, 'inbox')).length, { timeout: 20_000 }).toBe(2);
    const answers = await list(paul, 'inbox');
    expect(answers.map((m) => m.subject).sort()).toEqual([
      'Accepté : Réunion de chantier',
      'Refusé : Réunion de chantier',
    ]);
    const accepted = answers.find((m) => m.subject.startsWith('Accepté'));
    const read = await email.getMessage(paul, accepted?.id ?? '');
    expect(read.from).toEqual([{ name: 'Alice Petit', email: 'alice@un.test' }]);
    expect(read.to).toEqual([{ name: 'Paul Martin', email: 'paul@un.test' }]);
    expect(read.text.trim()).toBe('Alice Petit a accepté l’invitation « Réunion de chantier ».');
    const file = await email.getInvitation(paul, accepted?.id ?? '');
    expect(file?.ics).toContain('METHOD:REPLY');
    expect(file?.ics).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN="Alice Petit":mailto:alice@un.test');
    expect(file?.ics).toContain('SUMMARY:Réunion de chantier');
    expect(file?.answerAs).toBeNull();

    // Rangées dans Envoyés, rien dans Brouillons ; l'original est marqué « répondu ».
    expect((await list(alice, 'sent')).length).toBe(2);
    expect(await list(alice, 'drafts')).toEqual([]);
    expect((await email.getMessage(alice, id)).answered).toBe(true);
  });

  it('refuses a single date of a series, a cancellation, and two organizers', async () => {
    const plain = corpus();
    for (const ics of [
      plain.replace('SEQUENCE:0', 'RECURRENCE-ID:20270119T130000Z\r\nSEQUENCE:0'),
      plain.replace('METHOD:REQUEST', 'METHOD:CANCEL'),
      plain.replace('SEQUENCE:0', 'ORGANIZER:mailto:bob@example.org\r\nSEQUENCE:0'),
    ]) {
      const id = await append(alice, message(ics));
      expect((await email.getInvitation(alice, id))?.answerAs).toBeNull();
      await expect(email.answerInvitation(alice, id, 'accepted')).rejects.toBeInstanceOf(
        InvitationNotAnswerableError,
      );
    }
  });

  it('leaves no draft behind when the organizer cannot be reached', async () => {
    const id = await append(alice, message(corpus().replaceAll('paul@un.test', 'absent@un.test')));
    await expect(email.answerInvitation(alice, id, 'accepted')).rejects.toBeInstanceOf(
      RecipientsRefusedError,
    );
    expect(await list(alice, 'drafts')).toEqual([]);
    expect((await email.getInvitation(alice, id))?.answer).toBeNull();
  });
});
