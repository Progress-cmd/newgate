// Refus d'envoi (D-78) : ce que Stalwart répond à un compte plafonné, rejoué par un faux module
// mail. Le plafond lui-même est mesuré contre un vrai serveur dans tools/compat/mail.
import { type MailApi, MailboxFullError, StalwartUnavailableError } from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import { ForbiddenSenderError, RecipientsRefusedError, SendLimitReachedError } from '../index.ts';
import type { EmailContext } from './context.ts';
import { createEmailModule } from './email.ts';

const ctx: EmailContext = {
  tenantId: parseTenantId(newId()),
  userId: newId(),
  displayName: 'Alice',
  locale: 'fr',
  maxMessageBytes: 1000,
};

type Call = [string, Record<string, unknown>, string];

/** Module mail dont la soumission répond `submission` ; garde les modifications de messages. */
function fake(
  submission: object,
  deliveryStatus: object = {},
  statusFailures = 0,
  written: object = {},
) {
  let failures = statusFailures;
  const updates: unknown[] = [];
  const answer = ([method, args, id]: Call): Call => {
    const email = {
      id: 'd1',
      keywords: { $draft: true },
      from: [{ name: null, email: 'alice@un.test' }],
      to: [{ name: null, email: 'bob@un.test' }],
      size: 10,
      receivedAt: new Date().toISOString(),
    };
    if (method === 'Email/set') updates.push(args.update);
    const result: Record<string, object> = {
      'Email/get': { list: [email] },
      'Email/set': written,
      'Mailbox/get': {
        list: [
          { id: 's', role: 'sent' },
          { id: 'b', role: 'drafts' },
        ],
      },
      'EmailSubmission/set': submission,
      'EmailSubmission/get': { list: [{ deliveryStatus }] },
    };
    return [method, (result[method] ?? {}) as Record<string, unknown>, id];
  };
  const mail: Pick<MailApi, 'jmap' | 'uploadBlob' | 'downloadBlob' | 'listIdentities'> = {
    jmap: (_ctx, _scope, _using, calls) => {
      if ((calls as Call[])[0]?.[0] === 'EmailSubmission/get' && failures > 0) {
        failures -= 1;
        return Promise.reject(new StalwartUnavailableError('délai dépassé'));
      }
      return Promise.resolve({ methodResponses: (calls as Call[]).map(answer) });
    },
    uploadBlob: () => Promise.reject(new Error('inattendu')),
    downloadBlob: () => Promise.reject(new Error('inattendu')),
    listIdentities: () => Promise.resolve([{ id: 'i', email: 'alice@un.test', name: '' }]),
  };
  return {
    email: createEmailModule({
      mail,
      contentUrl: 'https://content.example.test',
      isActive: () => Promise.resolve(true),
    }),
    updates,
  };
}

const created = { created: { s: { id: 'x' } } };

describe('sendDraft', () => {
  it('puts the message back in the drafts when the daily limit stops every recipient', async () => {
    const { email, updates } = fake(created, {
      'bob@un.test': { delivered: 'no', smtpReply: '452 4.4.5 Rate limit exceeded' },
    });
    await expect(email.sendDraft(ctx, 'd1')).rejects.toBeInstanceOf(SendLimitReachedError);
    expect(updates).toEqual([{ d1: { mailboxIds: { b: true }, 'keywords/$draft': true } }]);
  });

  it('tells a refused address from the limit', async () => {
    const { email } = fake(created, {
      'bob@un.test': { delivered: 'no', smtpReply: '550 5.1.1 Mailbox does not exist.' },
    });
    await expect(email.sendDraft(ctx, 'd1')).rejects.toBeInstanceOf(RecipientsRefusedError);
    const partly = fake(created, {
      'bob@un.test': { delivered: 'queued', smtpReply: '250 2.1.5 Queued' },
      'x@un.test': { delivered: 'no', smtpReply: '452 4.4.5 Rate limit exceeded' },
    });
    expect(await partly.email.sendDraft(ctx, 'd1')).toEqual({
      refused: [{ email: 'x@un.test', reason: 'limit' }],
    });
    expect(partly.updates).toEqual([]);
  });

  it('never reports a message that has left as a failure', async () => {
    const status = { 'x@un.test': { delivered: 'no', smtpReply: '550 5.1.1 Unknown' } };
    const ok = { 'bob@un.test': { delivered: 'queued', smtpReply: '250 2.1.5 Queued' } };
    // Un raté passager : l'état est relu.
    const once = fake(created, { ...ok, ...status }, 1);
    expect(await once.email.sendDraft(ctx, 'd1')).toEqual({
      refused: [{ email: 'x@un.test', reason: 'unknown' }],
    });
    const down = fake(created, ok, 99);
    expect(await down.email.sendDraft(ctx, 'd1')).toEqual({ refused: [] });
  });

  it('maps the refusals of the submission itself', async () => {
    const refused = (type: string) => fake({ notCreated: { s: { type } } }).email;
    await expect(refused('forbiddenMailFrom').sendDraft(ctx, 'd1')).rejects.toBeInstanceOf(
      SendLimitReachedError,
    );
    await expect(refused('forbiddenFrom').sendDraft(ctx, 'd1')).rejects.toBeInstanceOf(
      ForbiddenSenderError,
    );
  });
});

it('says that a full mailbox cannot keep a draft (D-120)', async () => {
  const { email } = fake({}, {}, 0, { notCreated: { d: { type: 'overQuota' } } });
  const draft = { to: [], cc: [], bcc: [], subject: 'x', text: 'y', attachments: [] };
  await expect(email.createDraft(ctx, draft)).rejects.toBeInstanceOf(MailboxFullError);
});
