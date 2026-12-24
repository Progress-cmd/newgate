// Deux écritures sur le même message au même instant : Stalwart refuse la seconde (`forbidden`,
// « Another process modified this message »), sans rien appliquer. Rejoué ici par un faux module mail.
import { type MailApi, StalwartUnavailableError } from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import { describe, expect, it } from 'vitest';
import type { EmailContext } from './context.ts';
import { createEmailModule } from './email.ts';

const ctx: EmailContext = {
  tenantId: parseTenantId(newId()),
  userId: newId(),
  displayName: 'Alice',
  locale: 'fr',
  maxMessageBytes: 1000,
};

const INBOX = 'a';
const TRASH = 'b';
const DRAFTS = 'd';
type Args = Record<string, unknown>;
type Call = [string, Args, string];
type Patch = Record<string, unknown>;

/** Boîte en mémoire qui refuse les `conflicts` premières écritures ; `during` agit à chaque refus. */
function store(folders: Record<string, string>, conflicts: number, during?: () => void) {
  const messages = new Map(Object.entries(folders));
  const writes: Args[] = [];
  let left = conflicts;
  let created = 0;
  let found: string[] = [];
  const refused = (ids: string[]) =>
    Object.fromEntries(ids.map((id) => [id, { type: 'forbidden' }]));
  const set = (args: Args): Args => {
    const update = (args.update ?? {}) as Record<string, Patch>;
    const destroy = (args.destroy ?? []) as string[];
    if (args.create !== undefined) {
      created += 1;
      const id = `n${String(created)}`;
      messages.set(id, DRAFTS);
      return { created: { d: { id, size: 1 } } };
    }
    writes.push(args);
    if (left > 0) {
      left -= 1;
      during?.();
      return { notUpdated: refused(Object.keys(update)), notDestroyed: refused(destroy) };
    }
    for (const [id, { mailboxIds }] of Object.entries(update)) {
      if (mailboxIds !== undefined) messages.set(id, Object.keys(mailboxIds as object)[0] ?? '');
    }
    const gone = destroy.filter((id) => messages.delete(id));
    const missing = destroy.filter((id) => !gone.includes(id));
    return {
      destroyed: gone,
      notDestroyed: Object.fromEntries(missing.map((id) => [id, { type: 'notFound' }])),
    };
  };
  const view = (id: string) => ({
    id,
    keywords: messages.get(id) === DRAFTS ? { $draft: true } : {},
    mailboxIds: { [messages.get(id) ?? '']: true },
    size: 1,
    receivedAt: new Date().toISOString(),
  });
  const answer = ([method, args, id]: Call): Call => {
    if (method === 'Email/set') return [method, set(args), id];
    if (method === 'Mailbox/get') {
      const list = [
        { id: INBOX, role: 'inbox', name: 'Inbox' },
        { id: TRASH, role: 'trash', name: 'Trash' },
        { id: DRAFTS, role: 'drafts', name: 'Drafts' },
      ];
      return [method, { list }, id];
    }
    if (method === 'Email/query') {
      const { inMailbox } = (args.filter ?? {}) as { inMailbox?: string };
      found = [...messages].filter(([, box]) => box === inMailbox).map(([m]) => m);
      return [method, { ids: found }, id];
    }
    const ids = (args.ids as string[] | undefined) ?? found;
    return [method, { list: ids.filter((m) => messages.has(m)).map(view) }, id];
  };
  const mail: Pick<MailApi, 'jmap' | 'uploadBlob' | 'downloadBlob' | 'listIdentities'> = {
    jmap: (_ctx, _scope, _using, calls) =>
      Promise.resolve({ methodResponses: (calls as Call[]).map(answer) }),
    uploadBlob: () => Promise.reject(new Error('inattendu')),
    downloadBlob: () => Promise.reject(new Error('inattendu')),
    listIdentities: () => Promise.resolve([{ id: 'i', email: 'alice@un.test', name: '' }]),
  };
  const email = createEmailModule({
    mail,
    contentUrl: 'https://content.example.test',
    isActive: () => Promise.resolve(true),
  });
  return { email, messages, writes };
}

const draft = {
  to: [],
  cc: [],
  bcc: [],
  subject: 'Neuf',
  text: '',
  attachments: [],
};

describe('écritures simultanées sur un message', () => {
  it('tries a change again when another one has just gone through', async () => {
    const { email, messages, writes } = store({ m: INBOX }, 2);
    await email.updateMessage(ctx, 'm', { mailboxId: TRASH });
    expect(messages.get('m')).toBe(TRASH);
    expect(writes).toHaveLength(3);
  });

  it('gives up after a few attempts, and says the service is unavailable', async () => {
    const { email, messages, writes } = store({ m: INBOX }, 99);
    await expect(email.updateMessage(ctx, 'm', { mailboxId: TRASH })).rejects.toBeInstanceOf(
      StalwartUnavailableError,
    );
    expect(messages.get('m')).toBe(INBOX);
    expect(writes.length).toBeLessThan(10);
  });

  it('deletes for good a message being changed, and never calls it done', async () => {
    const once = store({ m: TRASH }, 1);
    await once.email.deleteMessage(ctx, 'm', { permanent: true });
    expect(once.messages.has('m')).toBe(false);
    const always = store({ m: TRASH }, 99);
    await expect(always.email.deleteMessage(ctx, 'm', { permanent: true })).rejects.toBeInstanceOf(
      StalwartUnavailableError,
    );
  });

  it('empties the trash despite a conflict, but keeps a message taken out meanwhile', async () => {
    const box = store({ m: TRASH }, 1);
    await box.email.emptyMailbox(ctx, TRASH);
    expect(box.messages.size).toBe(0);
    const rescued = store({ m: TRASH }, 1, () => rescued.messages.set('m', INBOX));
    await rescued.email.emptyMailbox(ctx, TRASH);
    expect(rescued.messages.get('m')).toBe(INBOX);
  });

  it('keeps the new text of a draft whose old version was being changed', async () => {
    const { email, messages } = store({ o: DRAFTS }, 1);
    const { id } = await email.updateDraft(ctx, 'o', draft);
    expect([...messages.keys()]).toEqual([id]);
  });

  it('leaves the old draft alone when it cannot be replaced', async () => {
    const { email, messages } = store({ o: DRAFTS }, 6);
    await expect(email.updateDraft(ctx, 'o', draft)).rejects.toBeInstanceOf(
      StalwartUnavailableError,
    );
    expect(messages.has('o')).toBe(true);
  });
});
