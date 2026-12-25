// Mots de passe d'application à profils (D-75), vus des clients : IMAP, soumission SMTP et CalDAV
// contre un vrai Stalwart. Alice et Bob sont de deux tenants.
import { randomUUID } from 'node:crypto';
import {
  imapCommand,
  imapQuote,
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  WireClient,
} from '@newgate/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccountDisabledError,
  CAPABILITIES,
  createJmapClient,
  mailAccountStatus,
  MailNotAvailableError,
  NotFoundError,
  type MailContext,
  StalwartUnavailableError,
} from '../src/index.ts';
import { startMailClientsFixture } from './support.ts';

let f: Awaited<ReturnType<typeof startMailClientsFixture>>;
let alice: MailContext;
let bob: MailContext;

const ALICE = 'alice@un.test';
const BOB = 'bob@un.test';

const DOMAIN = {
  '@type': 'upsert',
  object: 'Domain',
  matchOn: ['name'],
  value: { dom: { name: 'un.test' } },
};

/** Plan qui donne `<name>@un.test` au compte (le domaine précède dans le même plan). */
const withAlias = (ctx: MailContext, name: string) => ({
  '@type': 'upsert',
  object: 'Account',
  matchOn: ['name'],
  value: {
    [`acc-${name}`]: {
      '@type': 'User',
      name: ctx.userId,
      aliases: { 0: { name, domainId: '#dom', enable: true } },
    },
  },
});

beforeAll(async () => {
  f = await startMailClientsFixture();
  alice = f.user();
  bob = f.user();
  for (const ctx of [alice, bob]) await f.mail.ensureAccount(ctx);
  await f.stalwart.applyPlan(
    [DOMAIN, withAlias(alice, 'alice'), withAlias(bob, 'bob')]
      .map((op) => JSON.stringify(op))
      .join('\n'),
  );
}, 300_000);

afterAll(async () => {
  await f.close();
});

async function imap() {
  const client = await WireClient.tls(f.stalwart.imapPort);
  await client.until(/^\* OK/m, 10_000);
  return client;
}

/** `OK`, `NO`, ou `closed` quand Stalwart ferme la session sans répondre. */
async function status(client: WireClient, command: string): Promise<string> {
  return imapCommand(client, command).then(
    (r) => r.status,
    () => 'closed',
  );
}

async function imapLogin(user: string, secret: string): Promise<string> {
  const client = await imap();
  try {
    return await status(client, `LOGIN ${imapQuote(user)} ${imapQuote(secret)}`);
  } finally {
    client.close();
  }
}

async function smtpAuth(user: string, secret: string): Promise<number> {
  const client = await WireClient.tls(f.stalwart.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    return (await smtpCommand(client, `AUTH PLAIN ${plainAuth(user, secret)}`)).code;
  } finally {
    client.close();
  }
}

const basic = (user: string, secret: string) =>
  `Basic ${Buffer.from(`${user}:${secret}`).toString('base64')}`;

async function davStatus(ctx: MailContext, user: string, secret: string): Promise<number> {
  const response = await fetch(
    `${f.stalwart.baseUrl}/dav/cal/${ctx.userId}%40${f.stalwart.technicalDomain}/`,
    { method: 'PROPFIND', headers: { authorization: basic(user, secret), depth: '0' } },
  );
  await response.body?.cancel();
  return response.status;
}

describe('mail profile', () => {
  it('opens IMAP and SMTP submission with the readable address, neither DAV nor JMAP', async () => {
    const { secret, username } = await f.mail.createAppPassword(alice, 'Thunderbird', 'mail');
    expect(username).toBe(ALICE);
    expect(await imapLogin(ALICE, secret)).toBe('OK');
    expect(await smtpAuth(ALICE, secret)).toBe(235);
    expect([401, 403]).toContain(await davStatus(alice, ALICE, secret));
    const response = await fetch(f.stalwart.jmapUrl, {
      method: 'POST',
      headers: { authorization: basic(ALICE, secret), 'content-type': 'application/json' },
      body: JSON.stringify({
        using: [CAPABILITIES.core, CAPABILITIES.mail],
        methodCalls: [['Mailbox/get', { ids: null }, 'm']],
      }),
    });
    expect(response.ok ? await response.text() : response.status).not.toMatch(/"list"/);
  });

  it('gives the settings to type in a client, the readable address as user name', async () => {
    expect(await f.mail.getMailSettings(alice)).toEqual({
      imap: { host: f.stalwart.technicalDomain, port: 993 },
      smtp: { host: f.stalwart.technicalDomain, port: 465 },
      username: ALICE,
    });
  });

  it('is not offered to a user without a readable address', async () => {
    const carol = f.user();
    expect(await f.mail.getMailSettings(carol)).toBeNull();
    await expect(f.mail.createAppPassword(carol, 'x', 'mail')).rejects.toBeInstanceOf(
      MailNotAvailableError,
    );
    expect(await f.mail.listAppPasswords(carol)).toEqual([]);
  });

  it('shows the profile of each password', async () => {
    const dora = f.user();
    await f.mail.createAppPassword(dora, 'Agenda');
    expect((await f.mail.listAppPasswords(dora)).map((p) => [p.label, p.profile])).toEqual([
      ['Agenda', 'dav'],
    ]);
    const mail = await f.mail.createAppPassword(bob, 'Courrier', 'mail');
    expect((await f.mail.listAppPasswords(bob)).find((p) => p.id === mail.id)?.profile).toBe(
      'mail',
    );
  });

  it('closes an IDLE session at the next message once revoked, without announcing it', async () => {
    const password = await f.mail.createAppPassword(bob, 'Téléphone', 'mail');
    const client = await imap();
    expect(await status(client, `LOGIN ${imapQuote(BOB)} ${imapQuote(password.secret)}`)).toBe(
      'OK',
    );
    expect(await status(client, 'SELECT INBOX')).toBe('OK');
    client.write('i1 IDLE\r\n');
    await client.until(/^\+ /);
    await f.mail.revokeAppPassword(bob, password.id);
    const smtp = await WireClient.tcp(f.stalwart.smtpPort);
    await smtpReply(smtp);
    await smtpCommand(smtp, 'EHLO client.autre.test');
    await smtpCommand(smtp, 'MAIL FROM:<>');
    expect((await smtpCommand(smtp, `RCPT TO:<${BOB}>`)).code).toBe(250);
    const message = `From: <x@autre.test>\r\nTo: <${BOB}>\r\nSubject: x\r\nMessage-ID: <${randomUUID()}@autre.test>\r\n\r\nx`;
    expect((await smtpData(smtp, message)).code).toBe(250);
    smtp.close();
    await client.waitClosed(15_000);
    const tail = client.pending();
    client.close();
    expect(tail).toMatch(/^\* BYE/m);
    expect(tail).not.toMatch(/EXISTS/);
    expect(await imapLogin(BOB, password.secret)).not.toBe('OK');
  });

  it('neither shares a mailbox with another user nor shows them one', async () => {
    const a = await f.mail.createAppPassword(alice, 'ACL', 'mail');
    const b = await f.mail.createAppPassword(bob, 'ACL', 'mail');
    const client = await imap();
    await status(client, `LOGIN ${imapQuote(ALICE)} ${imapQuote(a.secret)}`);
    expect(await status(client, `CREATE "Secret Alice"`)).toBe('OK');
    for (const who of [BOB, `${bob.userId}@${f.stalwart.technicalDomain}`]) {
      expect(await status(client, `SETACL INBOX ${imapQuote(who)} lrs`), who).not.toBe('OK');
    }
    client.close();
    const other = await imap();
    await status(other, `LOGIN ${imapQuote(BOB)} ${imapQuote(b.secret)}`);
    const { text } = await imapCommand(other, 'LIST "" "*"');
    other.close();
    expect(text).toContain('INBOX');
    expect(text).not.toMatch(/Secret Alice|alice|Shared/i);
  });
});

describe('other credentials', () => {
  it('never opens IMAP nor SMTP with a DAV password, the only profile of 2.1', async () => {
    const { secret, username } = await f.mail.createAppPassword(alice, 'DAVx5');
    expect(username).toBe(`${alice.userId}@${f.stalwart.technicalDomain}`);
    expect(await davStatus(alice, username, secret)).toBe(207);
    for (const user of [username, ALICE]) {
      expect(await imapLogin(user, secret), user).not.toBe('OK');
      expect(await smtpAuth(user, secret), user).toBeGreaterThanOrEqual(500);
    }
  });

  it('refuses a Keycloak password and a Keycloak token, in IMAP and in SMTP', async () => {
    expect(await imapLogin(ALICE, 'dev-alice-password')).not.toBe('OK');
    expect(await smtpAuth(ALICE, 'dev-alice-password')).toBeGreaterThanOrEqual(500);

    const keycloak = await generateKeyPair('RS256');
    await exportJWK(keycloak.publicKey);
    const token = await new SignJWT({ email: ALICE, scope: 'openid email' })
      .setProtectedHeader({ alg: 'RS256', kid: 'keycloak' })
      .setIssuer('https://auth.un.test/realms/newgate')
      .setSubject(`${alice.userId}@${f.stalwart.technicalDomain}`)
      .setAudience('newgate-stalwart')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(keycloak.privateKey);
    const response = Buffer.from(`n,a=${ALICE},\x01auth=Bearer ${token}\x01\x01`).toString(
      'base64',
    );
    const client = await imap();
    expect(await status(client, `AUTHENTICATE OAUTHBEARER ${response}`)).not.toBe('OK');
    client.close();
    const smtp = await WireClient.tls(f.stalwart.submissionPort);
    await smtpReply(smtp);
    const ehlo = await smtpCommand(smtp, 'EHLO client.test');
    expect(ehlo.text).not.toMatch(/OAUTHBEARER|XOAUTH2/);
    expect((await smtpCommand(smtp, `AUTH OAUTHBEARER ${response}`)).code).toBeGreaterThanOrEqual(
      500,
    );
    smtp.close();
  });
});

describe('suspension (D-78)', () => {
  it('closes every access at once, and gives none of the old passwords back', async () => {
    const carol = f.user();
    await f.mail.ensureAccount(carol);
    await f.stalwart.applyPlan(
      [DOMAIN, withAlias(carol, 'carol')].map((op) => JSON.stringify(op)).join('\n'),
    );
    const mailPassword = await f.mail.createAppPassword(carol, 'Courrier', 'mail');
    const davPassword = await f.mail.createAppPassword(carol, 'Agenda');
    expect(await smtpAuth('carol@un.test', mailPassword.secret)).toBe(235);

    await f.mail.suspendAccount(carol);
    expect(await mailAccountStatus(f.mdb.open('mail'), carol)).toBe('disabled');
    expect(await smtpAuth('carol@un.test', mailPassword.secret)).toBeGreaterThanOrEqual(500);
    expect(await imapLogin('carol@un.test', mailPassword.secret)).not.toBe('OK');
    expect(await davStatus(carol, davPassword.username, davPassword.secret)).toBe(401);
    await expect(f.mail.createAppPassword(carol, 'x', 'mail')).rejects.toBeInstanceOf(
      AccountDisabledError,
    );
    // Relancer la commande ne casse rien.
    await f.mail.suspendAccount(carol);

    await f.mail.resumeAccount(carol);
    expect(await f.mail.listAppPasswords(carol)).toEqual([]);
    expect(await smtpAuth('carol@un.test', mailPassword.secret)).toBeGreaterThanOrEqual(500);
    const renewed = await f.mail.createAppPassword(carol, 'Courrier', 'mail');
    expect(await smtpAuth('carol@un.test', renewed.secret)).toBe(235);
  });

  it('remembers a cut that Stalwart did not finish, until it is done (D-119)', async () => {
    const dan = f.user();
    await f.mail.ensureAccount(dan);
    const password = await f.mail.createAppPassword(dan, 'Agenda');
    const pending = async () =>
      (
        await f.mdb.env.superuser.query<{ pending: boolean }>(
          'select cut_pending as pending from mail.accounts where user_id = $1',
          [dan.userId],
        )
      ).rows[0]?.pending;
    expect(await pending()).toBe(false);
    const unreachable = f.createMail(() => createJmapClient({ baseUrl: 'http://127.0.0.1:1' }));
    await expect(unreachable.suspendAccount(dan)).rejects.toBeInstanceOf(StalwartUnavailableError);
    expect(await pending()).toBe(true);
    expect(await davStatus(dan, password.username, password.secret)).toBe(207);
    await f.mail.suspendAccount(dan);
    expect(await pending()).toBe(false);
    expect(await davStatus(dan, password.username, password.secret)).toBe(401);
  });

  it('leaves no password created while the account was being cut (D-119)', async () => {
    const gina = f.user();
    await f.mail.ensureAccount(gina);
    // `admin mail-suspend`, dans un autre processus, finit juste avant que Stalwart ne crée le mot de passe.
    const slow = f.createMail((real) => ({
      ...real,
      async call(token, using, calls) {
        const [name, args] = calls[0] as [string, { create?: unknown }];
        if (name === 'x:AppPassword/set' && args.create !== undefined) {
          await f.mail.suspendAccount(gina);
        }
        return real.call(token, using, calls);
      },
    }));
    await expect(slow.createAppPassword(gina, 'Téléphone')).rejects.toBeInstanceOf(
      AccountDisabledError,
    );
    await f.mail.resumeAccount(gina);
    expect(await f.mail.listAppPasswords(gina)).toEqual([]);
  });

  it('revokes every password of one person at once, and only theirs', async () => {
    const [erin, frank] = [f.user(), f.user()];
    for (const who of [erin, frank]) await f.mail.ensureAccount(who);
    const own = [
      await f.mail.createAppPassword(erin, 'Téléphone'),
      await f.mail.createAppPassword(erin, 'Ordinateur'),
    ];
    const kept = await f.mail.createAppPassword(frank, 'Téléphone');
    await f.mail.revokeAllAppPasswords(erin);
    expect(await f.mail.listAppPasswords(erin)).toEqual([]);
    for (const { username, secret } of own)
      expect(await davStatus(erin, username, secret)).toBe(401);
    expect(await davStatus(frank, kept.username, kept.secret)).toBe(207);
    // Rien à révoquer : sans effet. Le compte, lui, reste ouvert.
    await f.mail.revokeAllAppPasswords(erin);
    expect((await f.mail.createAppPassword(erin, 'Nouveau')).secret).toBeTruthy();
  });

  it('knows no account of another tenant', async () => {
    const other = { ...f.user(), userId: bob.userId };
    await expect(f.mail.suspendAccount(other)).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.mail.resumeAccount(other)).rejects.toBeInstanceOf(NotFoundError);
    expect(await mailAccountStatus(f.mdb.open('mail'), bob)).toBe('active');
  });
});

describe('isolation between accounts, behind the guard (D-76)', () => {
  const USING = [CAPABILITIES.core, CAPABILITIES.mail];
  const as = async (ctx: MailContext) => {
    const { accountName } = await f.mail.ensureAccount(ctx);
    return `Bearer ${await f.tokens.sign(accountName, ['mail'])}`;
  };

  it('never gives a message of alice to bob, even by its blobId', async () => {
    const { accountId } = await f.mail.ensureAccount(alice);
    const bobAccount = (await f.mail.ensureAccount(bob)).accountId;
    const secret = `secret-${randomUUID()}`;
    const raw = `From: <${ALICE}>\r\nSubject: s\r\n\r\n${secret}`;
    const body = new Response(raw).body;
    if (body === null) throw new Error('corps absent');
    const { blobId } = await f.mail.uploadBlob(alice, 'mail', body, 'message/rfc822', 10_000);
    const imported = async (ctx: MailContext, account: string) => {
      const response = await fetch(f.stalwart.jmapUrl, {
        method: 'POST',
        headers: { authorization: await as(ctx), 'content-type': 'application/json' },
        body: JSON.stringify({
          using: USING,
          methodCalls: [
            ['Mailbox/query', { accountId: account, filter: { role: 'inbox' } }, 'q'],
            [
              'Email/parse',
              { accountId: account, blobIds: [blobId], fetchTextBodyValues: true },
              'p',
            ],
          ],
        }),
      });
      return response.text();
    };
    expect(await imported(alice, accountId)).toContain(secret);
    expect(await imported(bob, bobAccount)).not.toContain(secret);
    expect(await imported(bob, accountId)).not.toContain(secret);
    for (const account of [accountId, bobAccount]) {
      const download = await fetch(
        `${f.stalwart.baseUrl}/jmap/download/${account}/${blobId}/m.eml?accept=message/rfc822`,
        { headers: { authorization: await as(bob) } },
      );
      expect(await download.text(), account).not.toContain(secret);
      expect(download.status, account).toBeGreaterThanOrEqual(400);
    }
  });
});
