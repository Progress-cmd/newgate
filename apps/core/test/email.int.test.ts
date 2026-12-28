// Routes du webmail de bout en bout (D-76) : codes d'erreur, isolation (Bob, autre tenant, et Carol,
// même tenant, reçoivent 404) et rien d'un message dans les journaux.
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_URL, CONTENT_URL, type Groupware, startGroupware, type Who } from './groupware.ts';
import { EMAIL_SEARCHES_PER_MINUTE } from '@newgate/module-email';
import { CAPABILITIES } from '@newgate/module-mail';

let g: Groupware;
let alice: Who;
let bob: Who;
let carol: Who;
let dan: Who;

const MARK = {
  subject: 'marqueur-objet-7f3a',
  body: 'marqueur-corps-9c1d',
  name: 'marqueur-piece-5b2e.bin',
};

beforeAll(async () => {
  g = await startGroupware(['tenancy', 'identity', 'mail', 'email']);
  alice = g.person(g.tenants.acme, 'alice@acme.test');
  carol = g.person(g.tenants.acme, 'carol@acme.test');
  bob = g.person(g.tenants.globex, 'bob@globex.test');
  dan = g.person(g.tenants.acme, 'dan@acme.test');
  const accounts: Record<string, string> = {};
  for (const [name, who] of Object.entries({ alice, bob, carol })) {
    expect((await g.call(who, 'GET', '/email/mailboxes')).status).toBe(200);
    accounts[name] = ((await g.call(who, 'GET', '/me')).json.user as { id: string }).id;
  }
  await g.stalwart.applyPlan(
    [
      {
        '@type': 'upsert',
        object: 'Domain',
        matchOn: ['name'],
        value: { dom: { name: 'un.test' } },
      },
      ...Object.entries(accounts).map(([name, userId]) => ({
        '@type': 'upsert',
        object: 'Account',
        matchOn: ['name'],
        value: {
          [`acc-${name}`]: {
            '@type': 'User',
            name: userId,
            aliases: { 0: { name, domainId: '#dom', enable: true } },
          },
        },
      })),
    ]
      .map((op) => JSON.stringify(op))
      .join('\n'),
  );
}, 300_000);

afterAll(async () => {
  await g.close();
});

async function upload(who: Who, bytes: Uint8Array, headers: Record<string, string> = {}) {
  const res = await g.app.inject({
    method: 'POST',
    url: '/api/v1/email/attachments',
    headers: {
      authorization: `Bearer ${await g.token(who)}`,
      'content-type': 'application/octet-stream',
      ...headers,
    },
    payload: Buffer.from(bytes),
  });
  return { status: res.statusCode, json: JSON.parse(res.body) as Record<string, unknown> };
}

type Item = { id: string; subject: string };

async function mailboxId(who: Who, role: string): Promise<string> {
  const { json } = await g.call(who, 'GET', '/email/mailboxes');
  return (json.items as { id: string; role: string }[]).find((m) => m.role === role)?.id ?? '';
}

async function waitFor(who: Who, subject: string): Promise<Item> {
  const inbox = await mailboxId(who, 'inbox');
  for (let i = 0; i < 50; i++) {
    const { json } = await g.call(who, 'GET', `/email/messages?mailbox=${inbox}`);
    const found = (json.items as Item[]).find((m) => m.subject === subject);
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`${subject} jamais reçu`);
}

describe('email routes', () => {
  it('names the mailboxes in the language of the request', async () => {
    const res = await g.app.inject({
      url: '/api/v1/email/mailboxes',
      headers: { authorization: `Bearer ${await g.token(alice)}`, 'accept-language': 'en-GB,fr' },
    });
    const { items } = JSON.parse(res.body) as { items: { name: string }[] };
    expect(items[0]?.name).toBe('Inbox');
    const { json } = await g.call(alice, 'GET', '/email/mailboxes');
    expect((json.items as { name: string }[])[0]?.name).toBe('Boîte de réception');
  });

  it('carries a message with an attachment from Alice to Bob, and logs nothing of it', async () => {
    const file = randomBytes(100_000);
    const sent = await upload(alice, file);
    expect(sent.status).toBe(201);
    const draft = await g.call(alice, 'POST', '/email/drafts', {
      json: {
        to: [{ email: 'bob@un.test' }],
        subject: MARK.subject,
        text: MARK.body,
        attachments: [{ blobId: sent.json.blobId, name: MARK.name, type: 'image/png' }],
      },
    });
    expect(draft.status, draft.body).toBe(201);
    const id = draft.json.id as string;
    const result = await g.call(alice, 'POST', `/email/drafts/${id}/send`);
    expect([result.status, result.json]).toEqual([200, { refused: [] }]);

    const { id: received } = await waitFor(bob, MARK.subject);
    const message = await g.call(bob, 'GET', `/email/messages/${received}`);
    expect(message.json).toMatchObject({ text: MARK.body, attachments: [{ name: MARK.name }] });
    expect(
      (await g.call(bob, 'PATCH', `/email/messages/${received}`, { json: { seen: true } })).status,
    ).toBe(204);
    const reply = await g.call(bob, 'POST', `/email/messages/${received}/reply`, {
      json: { all: false, timeZone: 'Europe/Paris' },
    });
    expect(reply.json).toMatchObject({ subject: `Re: ${MARK.subject}`, inReplyTo: received });
    const forward = await g.call(bob, 'POST', `/email/messages/${received}/forward`, { json: {} });
    expect(forward.json).toMatchObject({ attachments: [{ name: MARK.name }] });

    const saved = await g.call(alice, 'PUT', '/email/signatures', {
      json: {
        email: 'alice@un.test',
        html: `<div>Zèbre <strong>signé</strong></div><script>x</script>`,
      },
    });
    expect([saved.status, saved.json]).toEqual([
      200,
      { email: 'alice@un.test', html: '<div>Zèbre <strong>signé</strong></div>' },
    ]);
    expect((await g.call(bob, 'GET', '/email/signatures')).json).not.toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ email: 'alice@un.test' }),
      ]) as unknown,
    });
    const kept = await g.call(alice, 'POST', '/email/drafts', { json: { html: '<b>Zèbre</b>' } });
    const again = await g.call(alice, 'GET', `/email/drafts/${kept.json.id as string}`);
    expect(again.json).toMatchObject({ html: '<b>Zèbre</b>', from: 'alice@un.test' });

    // Le texte cherché et le nom d'un dossier non plus ne sont pas journalisés.
    const [word = ''] = MARK.subject.split(' ');
    const found = await g.call(bob, 'GET', `/email/messages?q=${encodeURIComponent(word)}`);
    expect(found.status, found.body).toBe(200);
    const folder = await g.call(bob, 'POST', '/email/mailboxes', {
      json: { name: 'Dossier-Zèbre' },
    });
    expect(folder.json).toMatchObject({ role: null, name: 'Dossier-Zèbre' });

    const logs = g.logLines.join('\n');
    for (const secret of [
      'Zèbre',
      encodeURIComponent('Zèbre'),
      word,
      ...Object.values(MARK),
      'un.test',
      sent.json.blobId as string,
    ]) {
      expect(logs).not.toContain(secret);
    }
  });

  it('answers each refusal with its own problem', async () => {
    const problem = async (call: ReturnType<typeof g.call>) => {
      const { status, json } = await call;
      return [status, json.type];
    };
    const post = (json: unknown, who = alice) => g.call(who, 'POST', '/email/drafts', { json });
    expect(await problem(post({ identityId: 'zz' }))).toEqual([403, '/problems/forbidden-sender']);
    expect(await problem(post({ from: 'bob@un.test' }))).toEqual([
      400,
      '/problems/validation-failed',
    ]);
    expect(await problem(post({}, dan))).toEqual([409, '/problems/mail-not-available']);
    const empty = (await post({})).json.id as string;
    expect(await problem(g.call(alice, 'POST', `/email/drafts/${empty}/send`))).toEqual([
      422,
      '/problems/no-recipient',
    ]);
    const lost = (await post({ to: [{ email: 'personne@un.test' }] })).json.id as string;
    expect(await problem(g.call(alice, 'POST', `/email/drafts/${lost}/send`))).toEqual([
      422,
      '/problems/recipients-refused',
    ]);
    const inbox = await mailboxId(alice, 'inbox');
    expect(await problem(g.call(alice, 'DELETE', `/email/mailboxes/${inbox}/messages`))).toEqual([
      409,
      '/problems/mailbox-not-emptiable',
    ]);
    expect(await problem(g.call(alice, 'DELETE', `/email/mailboxes/${inbox}`))).toEqual([
      409,
      '/problems/mailbox-protected',
    ]);
    const folder = (name: string) => g.call(alice, 'POST', '/email/mailboxes', { json: { name } });
    const made = await folder('Factures');
    expect(made.status).toBe(201);
    expect(await problem(folder('FACTURES'))).toEqual([409, '/problems/mailbox-name-taken']);
    for (const name of ['', '   ', 'a/b', 'a\u202Eb', 'x'.repeat(101), '漢'.repeat(86)]) {
      expect((await folder(name)).status, JSON.stringify(name)).toBe(400);
    }
    const url = `/email/mailboxes/${made.json.id as string}`;
    expect((await g.call(alice, 'PATCH', url, { json: { name: 'Reçus' } })).status).toBe(204);
    await g.call(alice, 'PATCH', `/email/messages/${lost}`, {
      json: { mailboxId: made.json.id, flagged: true },
    });
    expect(await problem(g.call(alice, 'DELETE', url))).toEqual([
      409,
      '/problems/mailbox-not-empty',
    ]);
    await g.call(alice, 'DELETE', `/email/messages/${lost}`);
    expect((await g.call(alice, 'DELETE', url)).status).toBe(204);
    // Ni dossier ni texte cherché : la liste de quoi ?
    for (const query of [
      '',
      '?filter=lu',
      '?from=%20',
      '?to=a%0Ab',
      '?since=hier',
      '?since=0000-01-01T00:00:00Z',
      '?q=%20',
      `?q=${'x'.repeat(201)}`,
      '?q=a%00b',
    ]) {
      expect((await g.call(alice, 'GET', `/email/messages${query}`)).status, query).toBe(400);
    }
    expect(
      await problem(g.call(alice, 'GET', `/email/messages?mailbox=${inbox}&cursor=zz`)),
    ).toEqual([400, '/problems/invalid-cursor']);
    expect(await problem(g.call(null, 'GET', '/email/mailboxes'))).toEqual([
      401,
      '/problems/unauthenticated',
    ]);
  });

  it('lists a folder by exchange, and reads one', async () => {
    const subject = `échange ${randomUUID()}`;
    const draft = await g.call(alice, 'POST', '/email/drafts', {
      json: { to: [{ email: 'bob@un.test' }], subject, text: 'Bonjour' },
    });
    await g.call(alice, 'POST', `/email/drafts/${draft.json.id as string}/send`);
    const { id } = await waitFor(bob, subject);
    const answer = await g.call(bob, 'POST', '/email/drafts', {
      json: {
        ...{ to: [{ email: 'alice@un.test' }], subject: `Re: ${subject}` },
        ...{ text: 'Bien reçu', inReplyTo: id },
      },
    });
    await g.call(bob, 'POST', `/email/drafts/${answer.json.id as string}/send`);

    const inbox = await mailboxId(bob, 'inbox');
    const { json } = await g.call(bob, 'GET', `/email/messages?mailbox=${inbox}&grouped=true`);
    const row = (json.items as { id: string }[]).find((m) => m.id === id);
    expect(row).toMatchObject({
      conversation: {
        ...{ count: 2, more: false, members: [{ id }] },
        people: [
          { email: 'alice@un.test', me: false },
          { email: 'bob@un.test', me: true },
        ],
      },
    });
    const read = await g.call(bob, 'GET', `/email/messages/${id}/conversation`);
    expect(read.json).toMatchObject({
      items: [
        { id, sent: false },
        { sent: true, subject: `Re: ${subject}` },
      ],
      older: null,
    });
    // Une recherche et un filtre rendent des messages.
    for (const query of [
      `?mailbox=${inbox}&grouped=true&filter=unread`,
      `?mailbox=${inbox}&grouped=true&from=x`,
      `?mailbox=${inbox}&grouped=true&since=2026-01-01T00:00:00Z`,
      `?mailbox=${inbox}&grouped=true&q=x`,
      '?grouped=true&q=x',
      `?mailbox=${inbox}&grouped=oui`,
    ]) {
      expect((await g.call(bob, 'GET', `/email/messages${query}`)).status, query).toBe(400);
    }
    expect(
      (await g.call(bob, 'GET', `/email/messages/${id}/conversation?before=..%2F..`)).status,
    ).toBe(400);
  });

  it('reads an invitation and answers it for its own account only, and logs nothing of it (D-110)', async () => {
    const title = 'marqueur-reunion-41ab';
    const ics = readFileSync(
      new URL('../../../tools/compat/invitations/google-request.ics', import.meta.url),
      'utf8',
    )
      .replaceAll('alice@un.test', 'bob@un.test')
      .replaceAll('paul@example.org', 'alice@un.test')
      .replace('Réunion de chantier', title);
    const send = async (subject: string, files: Uint8Array[]) => {
      const attachments = await Promise.all(
        files.map(async (file) => ({
          blobId: (await upload(alice, file)).json.blobId,
          name: 'invite.ics',
          type: 'text/calendar',
        })),
      );
      const json = { to: [{ email: 'bob@un.test' }], subject, text: 'x', attachments };
      const draft = await g.call(alice, 'POST', '/email/drafts', { json });
      await g.call(alice, 'POST', `/email/drafts/${draft.json.id as string}/send`);
      return (await waitFor(bob, subject)).id;
    };
    const id = await send('invitation', [Buffer.from(ics)]);
    const url = `/email/messages/${id}/invitation`;
    expect((await g.call(bob, 'GET', url)).json).toEqual({
      invitation: {
        ics,
        organizer: { name: 'Paul Martin', email: 'alice@un.test' },
        answerAs: 'bob@un.test',
        answer: null,
      },
    });
    const answer = (who: Who, json: unknown, to = url) =>
      g.call(who, 'POST', `${to}/answer`, { json });
    expect((await answer(bob, { answer: 'maybe' })).status).toBe(400);
    expect((await answer(bob, { answer: 'accepted', to: 'x@un.test' })).status).toBe(400);
    expect((await g.call(carol, 'GET', url)).status).toBe(404);
    expect((await answer(carol, { answer: 'accepted' })).status).toBe(404);
    expect((await answer(bob, { answer: 'accepted' })).status).toBe(204);
    expect((await g.call(bob, 'GET', url)).json).toMatchObject({
      invitation: { answer: 'accepted' },
    });
    await waitFor(alice, `Accepté : ${title}`);

    const plain = `/email/messages/${await send('sans invitation', [])}/invitation`;
    expect((await g.call(bob, 'GET', plain)).json).toEqual({ invitation: null });
    const refused = await answer(bob, { answer: 'accepted' }, plain);
    expect([refused.status, refused.json.type]).toEqual([
      409,
      '/problems/invitation-not-answerable',
    ]);
    expect(g.logLines.join('')).not.toContain(title);
  });

  it('filters without a word, by several filters at once (D-130)', async () => {
    const get = async (query: string) => g.call(alice, 'GET', `/email/messages?${query}`);
    for (const query of [
      'filter=unread',
      'filter=unread&filter=flagged&filter=attachment',
      'from=personne-de-ce-nom&to=x&since=2026-01-01T00:00:00%2B01:00&before=2026-02-01T00:00:00Z',
    ]) {
      expect((await get(query)).status, query).toBe(200);
    }
    expect((await get('from=personne-de-ce-nom')).json.items).toEqual([]);
    expect(g.logLines.join('')).not.toContain('personne-de-ce-nom');
  });

  it('limits the searches of a user, not the reading of a folder', async () => {
    const inbox = await mailboxId(carol, 'inbox');
    const statuses = new Set<number>();
    for (let i = 0; i <= EMAIL_SEARCHES_PER_MINUTE; i++) {
      statuses.add(
        (await g.call(carol, 'GET', `/email/messages?${i % 2 === 0 ? 'q' : 'from'}=x`)).status,
      );
    }
    expect([...statuses]).toEqual([200, 429]);
    const status = async (query: string) =>
      (await g.call(carol, 'GET', `/email/messages?${query}`)).status;
    // Un mot ou une personne se cherchent sur tout le texte, même dans un seul dossier.
    for (const query of ['q=x', 'from=x', 'to=x']) {
      expect(await status(`mailbox=${inbox}&${query}`), query).toBe(429);
    }
    expect(await status('filter=unread')).toBe(429);
    expect(await status(`mailbox=${inbox}`)).toBe(200);
    expect(await status(`mailbox=${inbox}&filter=unread`)).toBe(200);
  });

  it('reads a date with its offset (D-130)', async () => {
    const { json } = await g.call(alice, 'POST', '/email/drafts', { json: { subject: 'heure' } });
    const drafts = await mailboxId(alice, 'drafts');
    // L'heure écrite à 12 h de l'UTC : lue sans son décalage, elle tomberait de l'autre côté.
    const written = (minutes: number, offset: '-12:00' | '+12:00') => {
      const shift = offset === '-12:00' ? -720 : 720;
      const wall = new Date(Date.now() + (minutes + shift) * 60_000).toISOString().slice(0, 19);
      return encodeURIComponent(wall + offset);
    };
    const found = async (query: string) => {
      const { json: page } = await g.call(
        alice,
        'GET',
        `/email/messages?mailbox=${drafts}&${query}`,
      );
      return (page.items as { id: string }[]).some(({ id }) => id === json.id);
    };
    expect(await found(`since=${written(-60, '+12:00')}`)).toBe(true);
    expect(await found(`since=${written(60, '-12:00')}`)).toBe(false);
  });

  it('destroys a message only when asked to, and tells one already sent', async () => {
    const draft = async () =>
      (
        await g.call(alice, 'POST', '/email/drafts', {
          json: { to: [{ email: 'bob@un.test' }], subject: 'suppression' },
        })
      ).json.id as string;
    const id = await draft();
    const path = `/email/messages/${id}`;
    const status = async (method: 'GET' | 'DELETE', url = path) =>
      (await g.call(alice, method, url)).status;
    expect(await status('DELETE')).toBe(204);
    expect(await status('DELETE')).toBe(204);
    expect(await status('GET')).toBe(200);
    expect(await status('DELETE', `${path}?permanent=true`)).toBe(204);
    expect(await status('GET')).toBe(404);

    const sent = await draft();
    const send = () => g.call(alice, 'POST', `/email/drafts/${sent}/send`);
    expect((await send()).status).toBe(200);
    const again = await send();
    expect([again.status, again.json.type]).toEqual([409, '/problems/draft-already-sent']);
  });

  it('applies the message size of the plan (mailMaxMessageMb)', async () => {
    const tenancy = g.modules.tenancy;
    const small = await tenancy?.createTenant({ kind: 'organization', name: 'P', planId: 'pro' });
    await tenancy?.setEntitlementOverrides(parseTenantId(small?.tenantId ?? ''), {
      mailMaxMessageMb: 1,
    });
    const eve = g.person(small?.tenantId ?? '', 'eve@petit.test');
    const refused = await upload(eve, randomBytes(2 ** 20 + 1));
    expect([refused.status, refused.json.type]).toEqual([413, '/problems/message-too-large']);
    expect((await upload(eve, randomBytes(1000))).status).toBe(201);
    expect((await upload(eve, randomBytes(10), { 'content-type': 'image/png' })).status).toBe(415);
  });

  it('answers 404 to Bob and Carol, with the body of an unknown identifier', async () => {
    const secret = await upload(alice, randomBytes(10));
    let id = (await g.call(alice, 'POST', '/email/drafts', { json: { subject: 'privé' } })).json
      .id as string;
    // L'identifiant visé ne doit exister chez personne d'autre.
    for (let i = 0; i < 6; i++) {
      const next = await g.call(alice, 'PUT', `/email/drafts/${id}`, {
        json: { subject: 'privé' },
      });
      expect(next.status).toBe(200);
      id = next.json.id as string;
    }
    for (const who of [bob, carol]) {
      const attempts: [Parameters<typeof g.call>[1], (id: string) => string, unknown?][] = [
        ['GET', (x) => `/email/messages/${x}`],
        ['GET', (x) => `/email/messages/${x}/conversation`],
        ['PATCH', (x) => `/email/messages/${x}`, { seen: true }],
        ['DELETE', (x) => `/email/messages/${x}`],
        ['GET', (x) => `/email/messages?mailbox=${x}`],
        ['GET', (x) => `/email/messages?mailbox=${x}&grouped=true`],
        ['PATCH', (x) => `/email/mailboxes/${x}`, { name: 'Pris' }],
        ['DELETE', (x) => `/email/mailboxes/${x}`],
        ['PUT', (x) => `/email/drafts/${x}`, {}],
        ['POST', (x) => `/email/drafts/${x}/send`],
        ['POST', (x) => `/email/messages/${x}/reply`, {}],
        ['POST', (x) => `/email/messages/${x}/forward`, {}],
      ];
      for (const [method, url, json] of attempts) {
        const opts = json === undefined ? {} : { json };
        const real = await g.call(who, method, url(id), opts);
        const unknown = await g.call(who, method, url('zzzzzz'), opts);
        expect(real.status, `${method} ${url('…')}`).toBe(404);
        const body = (res: typeof real) => ({ ...res.json, instance: null, requestId: null });
        expect(body(real)).toEqual(body(unknown));
      }
      for (const blobId of [secret.json.blobId, 'zzzzzz']) {
        const stolen = await g.call(who, 'POST', '/email/drafts', {
          json: { attachments: [{ blobId, name: 'a', type: 'image/png' }] },
        });
        expect([stolen.status, stolen.json.type]).toEqual([404, '/problems/not-found']);
      }
    }
    for (const url of ['/email/messages?mailbox=zz', '/email/messages/..%2F..']) {
      expect((await g.call(bob, 'GET', url)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await g.call(alice, 'GET', `/email/messages/${id}`)).json.subject).toBe('privé');
  });
});

describe('import of an old mailbox (D-106)', () => {
  const message = (subject: string, body = 'Bonjour.') =>
    [
      'From: Paul <paul@autre.test>',
      `Subject: ${subject}`,
      `Message-ID: <${randomUUID()}@autre.test>`,
      'Date: Tue, 03 Mar 2015 09:30:00 +0100',
      '',
      body,
      '',
    ].join('\r\n');

  function batch(messages: readonly string[], mailboxId: string): Buffer {
    const header = Buffer.from(
      JSON.stringify({
        messages: messages.map((raw) => ({
          size: Buffer.byteLength(raw),
          receivedAt: '2015-03-03T08:30:00Z',
          mailboxIds: [mailboxId],
          seen: true,
        })),
      }),
    );
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.byteLength);
    return Buffer.concat([length, header, ...messages.map((raw) => Buffer.from(raw))]);
  }

  async function send(who: Who | null, id: string, payload: Buffer, type?: string) {
    const res = await g.app.inject({
      method: 'POST',
      url: `/api/v1/email/imports/${id}/messages`,
      headers: {
        ...(who === null ? {} : { authorization: `Bearer ${await g.token(who)}` }),
        'content-type': type ?? 'application/octet-stream',
      },
      payload,
    });
    return { status: res.statusCode, json: JSON.parse(res.body) as Record<string, unknown> };
  }

  it('imports into nested folders, resumes without duplicates, cancels, and logs nothing of it', async () => {
    const made = await g.call(alice, 'POST', '/email/mailboxes', {
      json: { name: 'marqueur-parent-1a' },
    });
    const child = await g.call(alice, 'POST', '/email/mailboxes', {
      json: { name: 'marqueur-enfant-2b', parentId: made.json.id },
    });
    expect([child.status, child.json.parentId]).toEqual([201, made.json.id]);
    const folder = child.json.id as string;

    const opened = await g.call(alice, 'POST', '/email/imports');
    expect(opened.status, opened.body).toBe(201);
    const id = opened.json.id as string;
    const again = await g.call(alice, 'POST', '/email/imports');
    expect([again.status, again.json.type]).toEqual([409, '/problems/import-open']);

    const messages = [message('marqueur-import-3c', 'marqueur-texte-4d'), message('autre')];
    const sent = await send(alice, id, batch(messages, folder));
    expect([sent.status, sent.json]).toEqual([200, { outcomes: ['imported', 'imported'] }]);
    expect((await send(alice, id, batch(messages, folder))).status).toBe(200);
    const list = async () =>
      (await g.call(alice, 'GET', `/email/messages?mailbox=${folder}`)).json.items as Item[];
    expect(await list()).toHaveLength(2);
    expect((await g.call(alice, 'GET', `/email/imports/${id}`)).json).toMatchObject({
      state: 'running',
      imported: 2,
    });
    const known = await g.call(alice, 'POST', `/email/imports/${id}/known`, {
      json: { fingerprints: ['0'.repeat(64)] },
    });
    expect([known.status, known.json]).toEqual([200, { known: [] }]);

    expect((await g.call(alice, 'POST', `/email/imports/${id}/finish`)).json.state).toBe('done');
    const late = await send(alice, id, batch([message('tard')], folder));
    expect([late.status, late.json.type]).toEqual([409, '/problems/import-closed']);

    let state: unknown;
    for (let i = 0; i < 10 && state !== 'cancelled'; i++) {
      const step = await g.call(alice, 'POST', `/email/imports/${id}/cancel`);
      expect(step.status, step.body).toBe(200);
      state = step.json.state;
    }
    expect(state).toBe('cancelled');
    expect(await list()).toHaveLength(0);
    expect(
      ((await g.call(alice, 'GET', '/email/imports')).json.items as { id: string }[]).map(
        (item) => item.id,
      ),
    ).toEqual([id]);

    const logs = g.logLines.join('\n');
    for (const secret of ['marqueur-', 'paul@autre.test', 'autre.test']) {
      expect(logs).not.toContain(secret);
    }
  });

  it('refuses a batch that is malformed, too large, or beyond the plan', async () => {
    const tenant = await g.modules.tenancy?.createTenant({
      kind: 'organization',
      name: 'Import',
      planId: 'pro',
    });
    await g.modules.tenancy?.setEntitlementOverrides(parseTenantId(tenant?.tenantId ?? ''), {
      mailImportMb: 1,
      mailMaxMessageMb: 2,
    });
    const eve = g.person(tenant?.tenantId ?? '', 'eve@import.test');
    const inbox = await mailboxId(eve, 'inbox');
    const id = (await g.call(eve, 'POST', '/email/imports')).json.id as string;
    const answer = async (payload: Buffer, type?: string) => {
      const { status, json } = await send(eve, id, payload, type);
      return [status, json.type];
    };
    expect(await answer(Buffer.from([0, 0]))).toEqual([400, '/problems/invalid-batch']);
    expect(await answer(Buffer.concat([batch([message('a')], inbox), Buffer.from('x')]))).toEqual([
      400,
      '/problems/invalid-batch',
    ]);
    expect((await answer(batch([message('a')], inbox), 'message/rfc822'))[0]).toBe(415);
    expect(await answer(batch([message('a', 'x'.repeat(2 * 2 ** 20))], inbox))).toEqual([
      413,
      '/problems/message-too-large',
    ]);
    expect(await answer(batch([message('b', 'x'.repeat(2 ** 20))], inbox))).toEqual([
      409,
      '/problems/import-quota-reached',
    ]);
    expect((await answer(batch([message('c')], inbox)))[0]).toBe(200);
  });

  it('tells a real client why its batch is refused, even while it is still sending', async () => {
    const url = await g.app.listen({ port: 0, host: '127.0.0.1' });
    const big = batch([message('gros', 'x'.repeat(12 * 2 ** 20))], await mailboxId(carol, 'inbox'));
    const post = async (id: string, body: Buffer) => {
      const response = await fetch(`${url}/api/v1/email/imports/${id}/messages`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${await g.token(carol)}`,
          'content-type': 'application/octet-stream',
        },
        body: new Uint8Array(body),
      });
      return [response.status, ((await response.json()) as { type: string }).type];
    };
    for (let i = 0; i < 3; i++) {
      expect(await post(randomUUID(), big)).toEqual([404, '/problems/not-found']);
    }
    const { id } = (await g.call(carol, 'POST', '/email/imports')).json as { id: string };
    const elsewhere = batch([message('gros', 'x'.repeat(12 * 2 ** 20))], 'zzzz');
    for (let i = 0; i < 3; i++) {
      expect(await post(id, elsewhere)).toEqual([404, '/problems/not-found']);
      expect(await post(id, Buffer.concat([Buffer.from([255, 255, 255, 255]), big]))).toEqual([
        400,
        '/problems/invalid-batch',
      ]);
    }
    await g.call(carol, 'POST', `/email/imports/${id}/finish`);
  });

  it('answers 404 to Bob and Carol, with the body of an unknown import, and 401 to nobody', async () => {
    const id = (await g.call(alice, 'POST', '/email/imports')).json.id as string;
    const body = (json: Record<string, unknown>) => ({ ...json, instance: null, requestId: null });
    for (const who of [bob, carol]) {
      const lot = batch([message('volé')], await mailboxId(who, 'inbox'));
      const calls: ((
        target: string,
      ) => Promise<{ status: number; json: Record<string, unknown> }>)[] = [
        (x) => g.call(who, 'GET', `/email/imports/${x}`),
        (x) => g.call(who, 'POST', `/email/imports/${x}/known`, { json: { fingerprints: [] } }),
        (x) => g.call(who, 'POST', `/email/imports/${x}/finish`),
        (x) => g.call(who, 'POST', `/email/imports/${x}/cancel`),
        (x) => send(who, x, lot),
      ];
      for (const call of calls) {
        const real = await call(id);
        const unknown = await call(randomUUID());
        expect([real.status, unknown.status]).toEqual([404, 404]);
        expect(body(real.json)).toEqual(body(unknown.json));
      }
      const own = (await g.call(who, 'GET', '/email/imports')).json.items as { id: string }[];
      expect(own.map((item) => item.id)).not.toContain(id);
    }
    expect((await send(null, id, Buffer.alloc(4))).status).toBe(401);
    expect((await g.call(null, 'GET', '/email/imports')).status).toBe(401);
    expect((await g.call(alice, 'GET', `/email/imports/${id}`)).json.state).toBe('running');
  });
});

describe('content origin (D-77)', () => {
  const content = (path: string, headers: Record<string, string> = {}) =>
    g.app.inject({ url: path, headers: { host: new URL(CONTENT_URL).host, ...headers } });
  const policy = (images: string) =>
    "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; " +
    `style-src 'unsafe-inline'; img-src ${images}; form-action 'none'; base-uri 'none'; ` +
    `frame-ancestors ${APP_URL}`;
  const secured = {
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-dns-prefetch-control': 'off',
    'cache-control': 'private, no-store',
  };

  /** Message d'Alice à Bob écrit par un client quelconque, pièces jointes comprises. */
  async function open(parts: { name: string; type: string; body: string }[]) {
    const user = async (who: Who) => ({
      tenantId: parseTenantId(who.tenant),
      userId: ((await g.call(who, 'GET', '/me')).json.user as { id: string }).id,
    });
    const ctx = await user(bob);
    const raw = [
      'From: x@autre.test',
      'Subject: contenu',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary=b',
      '',
      '--b',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Bonjour<img src="https://t.autre.test/a.png"></p><script>alert(1)</script>',
      ...parts.flatMap(({ name, type, body }) => [
        '--b',
        `Content-Type: ${type}`,
        `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(body).toString('base64'),
      ]),
      '--b--',
      '',
    ].join('\r\n');
    const mail = g.modules.mail;
    if (mail === undefined) throw new Error('mail absent');
    const { blobId } = await mail.uploadBlob(
      ctx,
      'mail',
      new Response(raw).body ?? new ReadableStream(),
      'message/rfc822',
      2 ** 20,
    );
    const inbox = await mailboxId(bob, 'inbox');
    const { methodResponses } = await mail.jmap(
      ctx,
      'mail',
      [CAPABILITIES.core, CAPABILITIES.mail],
      [['Email/import', { emails: { i: { blobId, mailboxIds: { [inbox]: true } } } }, 'i']],
    );
    const [, result] = methodResponses[0] as [string, { created: { i: { id: string } } }];
    const { json } = await g.call(bob, 'GET', `/email/messages/${result.created.i.id}`);
    return json as {
      html: { url: string; urlWithImages: string };
      attachments: { url: string; previewUrl: string | null }[];
    };
  }
  const pathOf = (url: string | null | undefined) => new URL(url ?? '').pathname;

  it('serves the message with exactly the planned headers, and logs no ticket', async () => {
    const { html } = await open([]);
    expect(new URL(html.url).origin).toBe(CONTENT_URL);
    const page = await content(pathOf(html.url));
    expect(page.statusCode).toBe(200);
    expect(page.headers).toMatchObject({
      ...secured,
      'content-security-policy': policy('data:'),
      'content-type': 'text/html; charset=utf-8',
    });
    expect(page.headers['set-cookie']).toBeUndefined();
    expect(page.body).toContain('Bonjour');
    expect(page.body).not.toMatch(/script|autre\.test/);
    const withImages = await content(pathOf(html.urlWithImages));
    expect(withImages.headers['content-security-policy']).toBe(policy('data: https:'));
    expect(withImages.body).toContain('https://t.autre.test/a.png');

    const logs = g.logLines.join('\n');
    expect(logs).toContain('/m/[ticket]');
    expect(logs).not.toContain(pathOf(html.url).slice(3));
  });

  it('downloads a hostile attachment as plain bytes under a harmless name', async () => {
    const name = 'fac"ture\r\nSet-Cookie: a=b\u202egpj.exe';
    const { attachments } = await open([
      { name, type: 'text/html', body: '<script>alert(1)</script>' },
      { name: 'x.svg', type: 'image/svg+xml', body: '<svg onload="alert(1)"/>' },
    ]);
    for (const part of attachments) {
      expect(part.previewUrl).toBeNull();
      const served = await content(pathOf(part.url));
      expect(served.statusCode).toBe(200);
      expect(served.headers).toMatchObject({
        ...secured,
        'content-type': 'application/octet-stream',
        'content-security-policy': policy('data:'),
      });
      expect(served.headers['set-cookie']).toBeUndefined();
      const disposition = String(served.headers['content-disposition']);
      expect(disposition).toMatch(/^attachment; filename="[ -~]*"; filename\*=UTF-8''[!-~]+$/);
      expect(decodeURIComponent(disposition)).not.toMatch(/[\r\n\u202e]/);
    }
  });

  it('answers the same 404 page to any ticket that gives nothing, and only on its host', async () => {
    const { html } = await open([]);
    const path = pathOf(html.url);
    const missing = await content('/m/zzzz');
    expect([missing.statusCode, missing.headers['content-security-policy']]).toEqual([
      404,
      policy('data:'),
    ]);
    const elsewhere = await g.app.inject({ url: path, headers: { host: 'app.example.test' } });
    expect([elsewhere.statusCode, elsewhere.body]).toEqual([404, missing.body]);
    expect((await content(path.replace('/m/', '/a/'))).body).toBe(missing.body);
    // Altéré au début : à la fin, des bits de base64url ne comptent pas, et le ticket pouvait rester le même.
    const [, sealed = ''] = path.split('/m/');
    const forged = `/m/${sealed.startsWith('A') ? 'B' : 'A'}${sealed.slice(1)}`;
    expect((await content(forged)).body).toBe(missing.body);
    const head = await g.app.inject({
      method: 'HEAD',
      url: path,
      headers: { host: new URL(CONTENT_URL).host },
    });
    expect(head.statusCode).toBe(404);
  });
});
