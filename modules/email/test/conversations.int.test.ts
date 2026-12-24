// Conversations (D-108) contre un vrai Stalwart : une ligne par échange, et la lecture d'un échange.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CAPABILITIES, NotFoundError } from '@newgate/module-mail';
import { createEmailModule, type EmailApi, type EmailContext } from '../src/index.ts';
import { CONTENT, type EmailFixture, startEmailFixture } from './support.ts';

const MIB = 2 ** 20;
let f: EmailFixture;
let email: EmailApi;

function reader(displayName: string): EmailContext {
  return { ...f.user(), displayName, locale: 'fr', maxMessageBytes: 5 * MIB };
}

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({ mail: f.mail, ...CONTENT });
}, 300_000);

afterAll(async () => {
  await f.close();
});

async function boxId(ctx: EmailContext, role: string) {
  const found = (await email.listMailboxes(ctx)).find((m) => m.role === role);
  if (found === undefined) throw new Error(`dossier ${role} absent`);
  return found.id;
}

interface Posted {
  /** Rang dans l'échange : le premier fait autorité, les autres le citent. */
  n: number;
  thread: string;
  from?: string;
  boxes: string[];
  keywords?: Record<string, boolean>;
  headers?: string[];
  body?: string;
}

const at = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();

/** Dépose des messages d'un ou plusieurs échanges, comme un client IMAP ; rend leurs identifiants. */
async function post(ctx: EmailContext, posted: readonly Posted[]): Promise<string[]> {
  const ids: string[] = [];
  for (let start = 0; start < posted.length; start += 50) {
    const chunk = posted.slice(start, start + 50);
    const imports = await Promise.all(
      chunk.map(async ({ n, thread, from, boxes, keywords, headers, body }, i) => {
        const raw = [
          'MIME-Version: 1.0',
          `Message-ID: <${thread}-${String(n)}@autre.test>`,
          ...(n === 0 ? [] : [`References: <${thread}-0@autre.test>`]),
          `From: ${from ?? 'Paul <paul@autre.test>'}`,
          'To: lecture@un.test',
          `Subject: ${n === 0 ? '' : 'Re: '}${thread}`,
          ...(headers ?? []),
          '',
          body ?? `Message ${String(n)}`,
        ].join('\r\n');
        const { blobId } = await f.mail.uploadBlob(
          ctx,
          'mail',
          new Response(raw).body ?? new ReadableStream(),
          'message/rfc822',
          MIB,
        );
        const email = {
          blobId,
          mailboxIds: Object.fromEntries(boxes.map((id) => [id, true])),
          keywords: keywords ?? { $seen: true },
          receivedAt: at(n),
        };
        return [`i${String(i)}`, email] as const;
      }),
    );
    // Dans l'ordre : les suivants rejoignent le fil du premier.
    const { methodResponses } = await f.mail.jmap(
      ctx,
      'mail',
      [CAPABILITIES.core, CAPABILITIES.mail],
      [['Email/import', { emails: Object.fromEntries(imports) }, 'i']],
    );
    const [, { created }] = methodResponses[0] as [
      string,
      { created?: Record<string, { id: string }> },
    ];
    for (let i = 0; i < chunk.length; i++) {
      const id = created?.[`i${String(i)}`]?.id;
      if (id === undefined) throw new Error(JSON.stringify(methodResponses));
      ids.push(id);
    }
  }
  return ids;
}

const subject = (label: string) => `${label}-${randomUUID().slice(0, 8)}`;

describe('liste par échange', () => {
  it('shows one row per exchange, with its people, its count and its unread state', async () => {
    const ctx = reader('Lectrice');
    const [inbox, sent, trash, junk] = await Promise.all(
      ['inbox', 'sent', 'trash', 'junk'].map((role) => boxId(ctx, role)),
    );
    const [a, b] = [subject('terrasse'), subject('mairie')];
    const [first, reply, last, , , alone] = await post(ctx, [
      { n: 0, thread: a, boxes: [inbox ?? ''], keywords: {} },
      { n: 1, thread: a, boxes: [sent ?? ''], from: 'Lectrice <lecture@un.test>' },
      {
        ...{ n: 3, thread: a, boxes: [inbox ?? ''], from: 'Lea <lea@autre.test>' },
        keywords: { $seen: true, $flagged: true },
      },
      { n: 4, thread: a, boxes: [trash ?? ''], from: 'Jeté <jete@autre.test>' },
      { n: 5, thread: a, boxes: [junk ?? ''], from: 'Louche <louche@autre.test>' },
      { n: 0, thread: b, boxes: [inbox ?? ''] },
    ]);

    const { items, next } = await email.listMessages(ctx, {
      mailboxId: inbox ?? '',
      grouped: true,
    });
    expect(next).toBeNull();
    expect(items.map((m) => m.id)).toEqual([last, alone]);
    const [row, single] = items;
    expect(row?.conversation).toMatchObject({
      count: 3,
      people: [
        { email: 'paul@autre.test', me: false },
        { email: 'lecture@un.test', me: true },
        { email: 'lea@autre.test', me: false },
      ],
      // Seuls ceux du dossier : une action ne touche ni l'envoi, ni la corbeille.
      members: [
        { id: last, seen: true, flagged: true, mailboxIds: [inbox] },
        { id: first, seen: false, flagged: false, mailboxIds: [inbox] },
      ],
    });
    expect(row?.conversation?.members.map((m) => m.id)).not.toContain(reply);
    expect(single?.conversation).toMatchObject({ count: 1, members: [{ id: alone }] });
    // Sans regroupement : la liste d'avant, à l'identique.
    const plain = await email.listMessages(ctx, { mailboxId: inbox ?? '' });
    expect(plain.items.map((m) => m.id).sort()).toEqual([last, first, alone].sort());
    expect(plain.items.every((m) => !('conversation' in m))).toBe(true);
  });

  it('never calls a forged sender « me »', async () => {
    const ctx = reader('Visée');
    const inbox = await boxId(ctx, 'inbox');
    const thread = subject('usurpé');
    await post(ctx, [{ n: 0, thread, boxes: [inbox], from: 'Visée <lecture@un.test>' }]);
    const { items } = await email.listMessages(ctx, { mailboxId: inbox, grouped: true });
    expect(items[0]?.conversation?.people).toEqual([
      { name: 'Visée', email: 'lecture@un.test', me: false },
    ]);
  });

  it('pages through exchanges, without a gap when the last row leaves', async () => {
    const ctx = reader('Pages');
    const inbox = await boxId(ctx, 'inbox');
    const threads = Array.from({ length: 5 }, (_, i) => subject(`p${String(i)}`));
    await post(
      ctx,
      threads.flatMap((thread, i) => [
        { n: 0, thread, boxes: [inbox] },
        { n: 10 + i, thread, boxes: [inbox] },
      ]),
    );
    const paged = createEmailModule({ mail: f.mail, ...CONTENT, pageSize: 2 });
    const page = (cursor?: string | null) =>
      paged.listMessages(ctx, {
        ...{ mailboxId: inbox, grouped: true },
        ...(cursor == null ? {} : { cursor }),
      });
    const one = await page();
    const two = await page(one.next);
    const three = await page(two.next);
    const all = [...one.items, ...two.items, ...three.items];
    expect(all.map((m) => m.subject)).toEqual(threads.toReversed().map((t) => `Re: ${t}`));
    expect(three.next).toBeNull();
    // Un curseur ne vaut que pour la liste qui l'a rendu.
    await expect(
      paged.listMessages(ctx, { mailboxId: inbox, cursor: one.next ?? '' }),
    ).rejects.toThrow();

    for (const { id } of one.items[1]?.conversation?.members ?? [])
      await email.deleteMessage(ctx, id);
    const resumed = await page(one.next);
    expect(resumed.items.map((m) => m.subject)).toEqual(two.items.map((m) => m.subject));
  });

  it('keeps one row per message in the trash, the junk and the drafts', async () => {
    const ctx = reader('Corbeille');
    for (const role of ['trash', 'junk', 'drafts']) {
      const box = await boxId(ctx, role);
      const thread = subject(role);
      await post(ctx, [
        { n: 0, thread, boxes: [box] },
        { n: 1, thread, boxes: [box] },
      ]);
      const { items } = await email.listMessages(ctx, { mailboxId: box, grouped: true });
      expect(items, role).toHaveLength(2);
      expect(items.every((m) => m.conversation === undefined)).toBe(true);
    }
  });
});

describe('lecture d’un échange', () => {
  it('reads from the oldest to the newest, with what was sent, without trash nor junk', async () => {
    const ctx = reader('Échange');
    const [inbox, sent, trash, junk, drafts] = await Promise.all(
      ['inbox', 'sent', 'trash', 'junk', 'drafts'].map((role) => boxId(ctx, role)),
    );
    const thread = subject('échange');
    const [first, reply, , , , last] = await post(ctx, [
      { n: 0, thread, boxes: [inbox ?? ''] },
      { n: 1, thread, boxes: [sent ?? ''] },
      { n: 2, thread, boxes: [trash ?? ''] },
      { n: 3, thread, boxes: [junk ?? ''] },
      { n: 4, thread, boxes: [drafts ?? ''], keywords: { $draft: true } },
      { n: 5, thread, boxes: [inbox ?? ''], keywords: {} },
    ]);
    const read = await email.getConversation(ctx, last ?? '');
    expect(read.older).toBeNull();
    expect(read.items.map(({ id, sent: out, seen }) => [id, out, seen])).toEqual([
      [first, false, true],
      [reply, true, true],
      [last, false, false],
    ]);
  });

  it('keeps the sender and the warning of each message, even one slipped into the exchange', async () => {
    const ctx = reader('Glissé');
    const inbox = await boxId(ctx, 'inbox');
    const thread = subject('glissé');
    const auth = (result: string, domain: string) => [
      `Authentication-Results: ${f.stalwart.technicalDomain};\r\n\tdmarc=${result} header.from=${domain}`,
    ];
    const [, fake] = await post(ctx, [
      { n: 0, thread, boxes: [inbox], headers: auth('pass', 'autre.test') },
      {
        ...{ n: 1, thread, boxes: [inbox], from: 'Paul <paul@faux.test>' },
        headers: auth('fail', 'faux.test'),
      },
    ]);
    const { items } = await email.getConversation(ctx, fake ?? '');
    const views = await Promise.all(items.map((m) => email.getMessage(ctx, m.id)));
    expect(items.map((m) => m.from[0]?.email)).toEqual(['paul@autre.test', 'paul@faux.test']);
    expect(items.map((m) => m.senderVerified)).toEqual(views.map((m) => m.senderVerified));
    expect(items[1]?.senderVerified).toBe(false);
  });

  it('gives a 500-message exchange by hundreds, and bounds its row', async () => {
    const ctx = reader('Géant');
    const inbox = await boxId(ctx, 'inbox');
    const thread = subject('géant');
    const ids = await post(
      ctx,
      Array.from({ length: 500 }, (_, n) => ({ n, thread, boxes: [inbox] })),
    );
    const { items } = await email.listMessages(ctx, { mailboxId: inbox, grouped: true });
    expect(items).toHaveLength(1);
    expect(items[0]?.conversation?.members).toHaveLength(100);
    expect(items[0]?.conversation?.members[0]?.id).toBe(ids.at(-1));
    expect(items[0]?.conversation?.more).toBe(true);

    const seen: string[] = [];
    let before: string | null | undefined;
    do {
      const page = await email.getConversation(
        ctx,
        ids.at(-1) ?? '',
        before == null ? {} : { before },
      );
      expect(page.items.length).toBeLessThanOrEqual(100);
      seen.unshift(...page.items.map((m) => m.id));
      before = page.older;
    } while (before !== null);
    expect(seen).toEqual(ids);
  }, 120_000);

  it('puts an exchange imported in any order back in the order of its dates', async () => {
    const ctx = reader('Importé');
    const inbox = await boxId(ctx, 'inbox');
    const thread = subject('importé');
    // 150 messages, du plus récent au plus ancien : la première page rend les cent derniers.
    const order = Array.from({ length: 150 }, (_, i) => 149 - i);
    const ids = await post(
      ctx,
      order.map((n) => ({ n, thread, boxes: [inbox] })),
    );
    const oldestFirst = ids.toReversed();
    const { items, older } = await email.getConversation(ctx, ids[0] ?? '');
    expect(items.map((m) => m.id)).toEqual(oldestFirst.slice(50));
    const rest = await email.getConversation(ctx, ids[0] ?? '', { before: older ?? '' });
    expect(rest.items.map((m) => m.id)).toEqual(oldestFirst.slice(0, 50));
  });

  it('shows every message an action of the folder would take, and always the one asked for', async () => {
    const ctx = reader('Complet');
    const [inbox, archive, trash] = await Promise.all(
      ['inbox', 'archive', 'trash'].map((role) => boxId(ctx, role)),
    );
    const thread = subject('complet');
    // Un vieux message reçu, 120 archivés ensuite, et un brouillon rangé dans la boîte de réception.
    const ids = await post(ctx, [
      { n: 0, thread, boxes: [inbox ?? ''] },
      ...Array.from({ length: 120 }, (_, i) => ({ n: i + 1, thread, boxes: [archive ?? ''] })),
      { n: 121, thread, boxes: [inbox ?? ''], keywords: { $draft: true, $seen: true } },
    ]);
    const [row] = (await email.listMessages(ctx, { mailboxId: inbox ?? '', grouped: true })).items;
    const asked = { mailboxId: inbox ?? '' };
    const read = await email.getConversation(ctx, ids[0] ?? '', asked);
    const shown = read.items.map((m) => m.id);
    expect([shown[0], shown.at(-1)]).toEqual([ids[0], ids.at(-1)]);
    expect(row?.conversation?.members.map((m) => m.id)).toEqual([ids.at(-1)]);
    expect(read.older).not.toBeNull();

    // Presque tout à la corbeille : la page n'est jamais vide.
    const other = subject('jeté');
    const [kept] = await post(ctx, [
      { n: 0, thread: other, boxes: [inbox ?? ''] },
      ...Array.from({ length: 520 }, (_, i) => ({ n: i + 1, thread: other, boxes: [trash ?? ''] })),
    ]);
    const few = await email.getConversation(ctx, kept ?? '', asked);
    expect(few.items.map((m) => m.id)).toEqual([kept]);
  }, 60_000);

  it('reads nothing of someone else, nor an unknown message', async () => {
    const [ctx, other] = [reader('Une'), reader('Autre')];
    const [id] = await post(ctx, [
      { n: 0, thread: subject('à moi'), boxes: [await boxId(ctx, 'inbox')] },
    ]);
    await email.listMailboxes(other);
    await expect(email.getConversation(other, id ?? '')).rejects.toThrow(NotFoundError);
    await expect(email.getConversation(ctx, 'zzzz')).rejects.toThrow(NotFoundError);
    await expect(email.getConversation(ctx, 'pas un id !')).rejects.toThrow(NotFoundError);
  });

  it('acts on the shown messages only: one that arrived meanwhile stays', async () => {
    const ctx = reader('Entre-temps');
    const [inbox, sent, archive] = await Promise.all(
      ['inbox', 'sent', 'archive'].map((role) => boxId(ctx, role)),
    );
    const thread = subject('entre-temps');
    const [, reply] = await post(ctx, [
      { n: 0, thread, boxes: [inbox ?? ''] },
      { n: 1, thread, boxes: [sent ?? ''] },
      { n: 2, thread, boxes: [inbox ?? ''] },
    ]);
    const shown = await email.listMessages(ctx, { mailboxId: inbox ?? '', grouped: true });
    const [late] = await post(ctx, [{ n: 3, thread, boxes: [inbox ?? ''], keywords: {} }]);
    for (const { id } of shown.items[0]?.conversation?.members ?? []) {
      await email.updateMessage(ctx, id, { mailboxId: archive ?? '', from: inbox ?? '' });
    }
    const left = await email.listMessages(ctx, { mailboxId: inbox ?? '', grouped: true });
    expect(left.items.map((m) => m.id)).toEqual([late]);
    expect(left.items[0]?.conversation?.members.map((m) => m.id)).toEqual([late]);
    expect((await email.getMessage(ctx, reply ?? '')).mailboxIds).toEqual([sent]);
  });
});
