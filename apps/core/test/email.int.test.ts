// Routes du webmail de bout en bout (D-76) : codes d'erreur, isolation (Bob, autre tenant, et Carol,
// même tenant, reçoivent 404) et rien d'un message dans les journaux.
import { randomBytes } from 'node:crypto';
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
    for (const query of ['', '?filter=unread', '?q=%20', `?q=${'x'.repeat(201)}`, '?q=a%00b']) {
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

  it('limits the searches of a user, not the reading of a folder', async () => {
    const inbox = await mailboxId(carol, 'inbox');
    const statuses = new Set<number>();
    for (let i = 0; i <= EMAIL_SEARCHES_PER_MINUTE; i++) {
      statuses.add((await g.call(carol, 'GET', '/email/messages?q=x')).status);
    }
    expect([...statuses]).toEqual([200, 429]);
    expect((await g.call(carol, 'GET', `/email/messages?mailbox=${inbox}`)).status).toBe(200);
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
        ['PATCH', (x) => `/email/messages/${x}`, { seen: true }],
        ['DELETE', (x) => `/email/messages/${x}`],
        ['GET', (x) => `/email/messages?mailbox=${x}`],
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
