// Routes du webmail de bout en bout (D-76) : codes d'erreur, isolation (Bob, autre tenant, et Carol,
// même tenant, reçoivent 404) et rien d'un message dans les journaux.
import { randomBytes } from 'node:crypto';
import { parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Groupware, startGroupware, type Who } from './groupware.ts';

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

    const logs = g.logLines.join('\n');
    for (const secret of [...Object.values(MARK), 'un.test', sent.json.blobId as string]) {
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
    expect(
      await problem(g.call(alice, 'GET', `/email/messages?mailbox=${inbox}&cursor=zz`)),
    ).toEqual([400, '/problems/invalid-cursor']);
    expect(await problem(g.call(null, 'GET', '/email/mailboxes'))).toEqual([
      401,
      '/problems/unauthenticated',
    ]);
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
        ['PATCH', (x) => `/email/messages/${x}`, { seen: true }],
        ['DELETE', (x) => `/email/messages/${x}`],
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
