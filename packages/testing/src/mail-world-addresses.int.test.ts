import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { smtpCommand, smtpData, smtpReply, WireClient } from './mail-wire.ts';
import { type MailWorld, startMailWorld } from './mail-world.ts';
import { JMAP_CAPABILITY, MAIL_SCOPE } from './stalwart-mail.ts';
import { ADDRESS_SERVICE_ID } from './stalwart-plan.ts';

/*
 * Faits 40 à 44 de Stalwart 1.2.4 (docs/notes/stalwart-1.2.md), base de D-105 : adresses posées en
 * service par un compte étroit, redirections par `MailRule`. Une montée de version qui en casse un
 * rouvre la décision.
 */

const FULL = 'urn:stalwart:oauth:scope:full';
const DOMAIN = 'newgate.test';
const WAIT = { timeout: 20_000, interval: 1_000 };
type Response = [string, Record<string, unknown>, string];

let world: MailWorld;
beforeAll(async () => {
  world = await startMailWorld({
    newgatePlan: [
      {
        '@type': 'upsert',
        object: 'Domain',
        matchOn: ['name'],
        value: { 'dom-lisible': { name: DOMAIN } },
      },
      // Les essais lisent les boîtes en boucle : ni limite anonyme, ni limite par compte.
      {
        '@type': 'update',
        object: 'Http',
        value: { rateLimitAnonymous: null, rateLimitAuthenticated: null },
      },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n'),
  });
  await world.dns.set(
    DOMAIN,
    [
      `@ 5 IN MX 10 ${world.newgate.smtpHost}.`,
      '@ 5 IN TXT "v=spf1 -all"',
      '_dmarc 5 IN TXT "v=DMARC1; p=none"',
    ].join('\n'),
  );
  // Avant leur chargement, un pourriel passerait pour un message ordinaire.
  await logged('spam.rules-updated');
}, 300_000);
afterAll(async () => {
  await world.close();
});

/** Attend une ligne du journal de Stalwart qui contient tous ces mots. */
async function logged(...words: string[]) {
  const deadline = Date.now() + 60_000;
  const seen = () =>
    world.newgate
      .logs()
      .split('\n')
      .some((line) => words.every((word) => line.includes(word)));
  while (!seen()) {
    if (Date.now() > deadline) throw new Error(`jamais au journal : ${words.join(' ')}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function jmap(authorization: string, methodCalls: unknown[]): Promise<Response[]> {
  const response = await fetch(world.newgate.jmapUrl, {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({
      using: Object.values(JMAP_CAPABILITY),
      methodCalls,
    }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`JMAP ${String(response.status)}: ${text}`);
  return (JSON.parse(text) as { methodResponses: Response[] }).methodResponses;
}

/** Appels d'un compte, avec un jeton d'une seule portée ; `id` est son compte. */
async function as(userId: string, scope: string, calls: (id: string) => unknown[]) {
  const authorization = `Bearer ${await world.issuer.sign({ sub: userId, aud: 'newgate-stalwart', scope, client_id: 'newgate-core' })}`;
  const session = await fetch(`${world.newgate.baseUrl}/jmap/session`, {
    headers: { authorization },
  });
  const { primaryAccounts } = (await session.json()) as { primaryAccounts: Record<string, string> };
  const id =
    primaryAccounts[JMAP_CAPABILITY.stalwart] ?? primaryAccounts[JMAP_CAPABILITY.mail] ?? '';
  return jmap(authorization, calls(id));
}
const service = (calls: (id: string) => unknown[]) => as(ADDRESS_SERVICE_ID, FULL, calls);

async function idOf(object: 'Account' | 'Domain', name: string): Promise<string> {
  const [answer] = await service((id) => [
    [`x:${object}/query`, { accountId: id, filter: { name } }, 'q'],
  ]);
  const found = (answer?.[1].ids as string[] | undefined)?.[0];
  if (found === undefined) throw new Error(`${object} introuvable : ${JSON.stringify(answer)}`);
  return found;
}

/** Correctif d'un compte par le compte de service ; rend le refus, ou `null`. */
async function patch(userId: string, value: Record<string, unknown>) {
  const target = await idOf('Account', userId);
  const [answer] = await service((id) => [
    ['x:Account/set', { accountId: id, update: { [target]: value } }, 's'],
  ]);
  const refused = answer?.[1].notUpdated as Record<string, { type: string }> | undefined;
  return refused?.[target]?.type ?? (answer?.[0] === 'error' ? answer[1].type : null);
}

const alias = async (local: string) => ({
  name: local,
  domainId: await idOf('Domain', DOMAIN),
  enable: true,
});

/** Utilisateur au compte ouvert, avec une adresse lisible posée en service. */
async function member(local = `m-${randomUUID().slice(0, 8)}`) {
  const userId = randomUUID();
  const account = await world.newgate.account(userId);
  expect(await patch(userId, { aliases: { 0: await alias(local) } })).toBeNull();
  return { userId, account, address: `${local}@${DOMAIN}` };
}

const redirectRule = (address: string, to: string, keepCopy: boolean, moveTo?: string) => ({
  name: `redirection ${address}`,
  isEnabled: true,
  conditions: {
    matchAll: { 0: { '@type': 'RecipientAddress', operator: 'is', values: { [address]: true } } },
    matchNone: {
      0: { '@type': 'SpamScore', percent: 50 },
      1: {
        '@type': 'Header',
        header: 'Authentication-Results',
        operator: 'contains',
        values: { 'dmarc=fail': true },
      },
    },
  },
  actions: {
    redirect: { addresses: { [to]: true }, keepCopy },
    ...(moveTo !== undefined && { moveTo: { [moveTo]: true } }),
  },
});

async function redirect(
  userId: string,
  address: string,
  to: string,
  keepCopy = true,
  moveTo?: string,
) {
  const r = redirectRule(address, to, keepCopy, moveTo);
  const [answer] = await as(userId, MAIL_SCOPE.mail, (id) => [
    ['x:MailRule/set', { accountId: id, create: { r } }, 's'],
  ]);
  const created = answer?.[1].created as Record<string, { id: string }> | undefined;
  if (!created?.r) throw new Error(`MailRule/set : ${JSON.stringify(answer)}`);
  return created.r.id;
}

/** Messages reçus de l'extérieur sur le port 25, dans une seule connexion. */
async function inbound(
  to: string,
  subjects: string[],
  { from, headerFrom = from }: { from: string; headerFrom?: string } = {
    from: 'ami@externe.test',
  },
) {
  const client = await WireClient.tcp(world.newgate.smtpPort);
  const codes: number[] = [];
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO mx.externe.test');
    for (const subject of subjects) {
      await smtpCommand(client, `MAIL FROM:<${from}>`);
      const rcpt = await smtpCommand(client, `RCPT TO:<${to}>`);
      if (rcpt.code !== 250) {
        codes.push(rcpt.code);
        await smtpCommand(client, 'RSET');
        continue;
      }
      const message = [
        `From: <${headerFrom}>`,
        `To: <${to}>`,
        `Subject: ${subject}`,
        `Message-ID: <${randomUUID()}@externe.test>`,
        `Date: ${new Date().toUTCString()}`,
        '',
        'Bonjour.',
      ];
      codes.push((await smtpData(client, message.join('\r\n'))).code);
    }
  } finally {
    client.close();
  }
  return codes;
}

const external = async () => {
  const local = `d-${randomUUID().slice(0, 8)}`;
  await world.external.account(local);
  return {
    address: `${local}@externe.test`,
    with: async (subject: string) =>
      (await world.external.mailbox(local)).filter((m) => m.includes(`Subject: ${subject}\r\n`)),
  };
};
const kept = async (user: { account: { rawMessages(): Promise<string[]> } }, subject: string) =>
  (await user.account.rawMessages()).filter((m) => m.includes(`Subject: ${subject}\r\n`));

describe('fait 40 : une adresse se pose et se retire en service', () => {
  it('delivers to it at once, lists its identity, then refuses it once removed', async () => {
    const alice = await member();
    expect(await inbound(alice.address, ['posée'])).toEqual([250]);
    await expect.poll(async () => (await kept(alice, 'posée')).length, WAIT).toBe(1);
    const emails = async () => {
      const [answer] = await as(alice.userId, MAIL_SCOPE.mail, (id) => [
        ['Identity/get', { accountId: id, ids: null }, 'i'],
      ]);
      return (answer?.[1].list as { email: string }[]).map((i) => i.email);
    };
    expect(await emails()).toContain(alice.address);
    expect(await patch(alice.userId, { aliases: {} })).toBeNull();
    expect(await inbound(alice.address, ['retirée'])).toEqual([550]);
    expect(await emails()).not.toContain(alice.address);
  });

  it('refuses an address held by another account', async () => {
    const alice = await member();
    const bob = await member();
    const taken = { 0: await alias(alice.address.split('@')[0] ?? '') };
    expect(await patch(bob.userId, { aliases: taken })).toBe('primaryKeyViolation');
  });
});

describe('fait 41 : ce que le compte de service ne peut pas faire', () => {
  it('creates no account nor domain, reads no mail, sets no secret, grants nothing it lacks', async () => {
    const alice = await member();
    const account = await idOf('Account', alice.userId);
    const domainId = await idOf('Domain', DOMAIN);
    const answers = await service((id) => [
      [
        'x:Account/set',
        { accountId: id, create: { n: { '@type': 'User', name: 'nouveau', domainId } } },
        'a',
      ],
      ['x:Account/set', { accountId: id, destroy: [account] }, 'b'],
      ['x:Domain/set', { accountId: id, create: { n: { name: 'autre.test' } } }, 'c'],
      ['x:Role/get', { accountId: id }, 'd'],
      ['Email/query', { accountId: account }, 'e'],
    ]);
    expect(answers.map(([name, body]) => [name, body.type])).toEqual([
      ['error', 'forbidden'],
      ['error', 'forbidden'],
      ['error', 'forbidden'],
      ['error', 'forbidden'],
      ['error', 'accountNotFound'],
    ]);
    const secret = { 0: { '@type': 'Password', secret: 'dev-Tres-Long-Secret-1234' } };
    expect(await patch(alice.userId, { credentials: secret })).toBe('forbidden');
    const impersonate = { '@type': 'Merge', enabledPermissions: { impersonate: true } };
    expect(await patch(alice.userId, { permissions: impersonate })).toBe('forbidden');
  });

  it('is needed: a user token of the full scope cannot change an account', async () => {
    const alice = await member();
    const account = await idOf('Account', alice.userId);
    const [answer] = await as(alice.userId, FULL, (id) => [
      ['x:Account/set', { accountId: id, update: { [account]: { aliases: {} } } }, 's'],
    ]);
    expect(answer?.[1].type).toBe('forbidden');
  });
});

describe('fait 42 : une règle redirige une seule adresse', () => {
  it('forwards that address only, with or without a copy', async () => {
    const alice = await member();
    const second = `s-${randomUUID().slice(0, 8)}`;
    const first = await alias(alice.address.split('@')[0] ?? '');
    await patch(alice.userId, { aliases: { 0: first, 1: await alias(second) } });
    const there = await external();
    await redirect(alice.userId, alice.address, there.address);
    await inbound(alice.address, ['avec copie']);
    await inbound(`${second}@${DOMAIN}`, ['autre adresse']);
    await expect.poll(async () => (await there.with('avec copie')).length, WAIT).toBe(1);
    await expect.poll(async () => (await kept(alice, 'autre adresse')).length, WAIT).toBe(1);
    expect(await kept(alice, 'avec copie')).toHaveLength(1);
    expect(await there.with('autre adresse')).toHaveLength(0);

    const bob = await member();
    await redirect(bob.userId, bob.address, there.address, false);
    await inbound(bob.address, ['sans copie']);
    await expect.poll(async () => (await there.with('sans copie')).length, WAIT).toBe(1);
    expect(await kept(bob, 'sans copie')).toHaveLength(0);
  });

  it('keeps spam here, even without a copy', async () => {
    const alice = await member();
    const there = await external();
    await redirect(alice.userId, alice.address, there.address, false);
    const gtube = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';
    // Seul l'objet compte pour cette règle.
    expect(await inbound(alice.address, [gtube])).toEqual([250]);
    await inbound(alice.address, ['après']);
    await expect.poll(async () => (await there.with('après')).length, WAIT).toBe(1);
    await expect.poll(async () => (await kept(alice, gtube)).length, WAIT).toBe(1);
    expect(await there.with(gtube)).toHaveLength(0);
  });

  it('is out of reach of an application password', async () => {
    const alice = await member();
    const { account, address } = alice;
    const basic = `Basic ${Buffer.from(`${address}:${account.password}`).toString('base64')}`;
    const [answer] = await jmap(basic, [
      ['x:MailRule/set', { create: { r: redirectRule(address, 'x@externe.test', true) } }, 's'],
    ]);
    expect(answer?.[1].type).toBe('forbidden');
  });
});

describe('fait 43 : enveloppe, avis de non-remise, usurpation et boucles', () => {
  it('leaves with the technical address as envelope sender, the From untouched', async () => {
    const alice = await member();
    const there = await external();
    await redirect(alice.userId, alice.address, there.address);
    await inbound(alice.address, ['enveloppe']);
    await expect.poll(async () => (await there.with('enveloppe')).length, WAIT).toBe(1);
    const [message = ''] = await there.with('enveloppe');
    expect(message).toContain(`Return-Path: <${alice.account.address}>`);
    expect(message).toContain('From: <ami@externe.test>');
  });

  it('says nothing when the destination refuses: without a copy, the message is lost', async () => {
    const alice = await member();
    const gone = `inconnu-${randomUUID()}@externe.test`;
    await redirect(alice.userId, alice.address, gone, false);
    await inbound(alice.address, ['perdu']);
    await logged('delivery.dsn-perm-fail', gone);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(await alice.account.rawMessages()).toEqual([]);
  });

  it('can file the copy in the trash, so that a refused message is not lost', async () => {
    const alice = await member();
    const mailboxes = async () => {
      const [boxes, , mails] = await as(alice.userId, MAIL_SCOPE.mail, (id) => [
        ['Mailbox/get', { accountId: id, ids: null, properties: ['role'] }, 'b'],
        ['Email/query', { accountId: id }, 'q'],
        [
          'Email/get',
          {
            accountId: id,
            '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' },
            properties: ['mailboxIds'],
          },
          'g',
        ],
      ]);
      return {
        trash: (boxes?.[1].list as { id: string; role: string | null }[]).find(
          (box) => box.role === 'trash',
        )?.id,
        filed: (mails?.[1].list as { mailboxIds: Record<string, boolean> }[]).map((mail) =>
          Object.keys(mail.mailboxIds),
        ),
      };
    };
    const { trash } = await mailboxes();
    const gone = `inconnu-${randomUUID()}@externe.test`;
    await redirect(alice.userId, alice.address, gone, true, trash);
    await inbound(alice.address, ['refusé']);
    await logged('delivery.dsn-perm-fail', gone);
    await expect.poll(async () => (await mailboxes()).filed, WAIT).toEqual([[trash]]);
  });

  it('receives a notice sent later to the technical address, and does not forward it', async () => {
    const alice = await member();
    const there = await external();
    await redirect(alice.userId, alice.address, there.address, false);
    const notice = { from: '', headerFrom: 'mailer-daemon@externe.test' };
    expect(await inbound(alice.account.address, ['avis tardif'], notice)).toEqual([250]);
    await expect.poll(async () => (await kept(alice, 'avis tardif')).length, WAIT).toBe(1);
    expect(await there.with('avis tardif')).toHaveLength(0);
  });

  it('never forwards a message that pretends to come from our domain', async () => {
    const alice = await member();
    const there = await external();
    await redirect(alice.userId, alice.address, there.address, false);
    const forged = { from: 'pirate@externe.test', headerFrom: `direction@${DOMAIN}` };
    expect(await inbound(alice.address, ['usurpé'], forged)).toEqual([250]);
    await inbound(alice.address, ['témoin']);
    await expect.poll(async () => (await there.with('témoin')).length, WAIT).toBe(1);
    const [message = ''] = await kept(alice, 'usurpé');
    expect(message).toContain('dmarc=fail');
    expect(await there.with('usurpé')).toHaveLength(0);
  });

  it('stops a loop between two accounts', async () => {
    const alice = await member();
    const bob = await member();
    await redirect(alice.userId, alice.address, bob.address);
    await redirect(bob.userId, bob.address, alice.address);
    await inbound(alice.address, ['boucle']);
    await expect.poll(async () => (await kept(bob, 'boucle')).length, WAIT).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect((await kept(alice, 'boucle')).length).toBeLessThanOrEqual(2);
    expect((await kept(bob, 'boucle')).length).toBeLessThanOrEqual(2);
  });
});

describe('fait 44 : redirections et plafond d’envoi', () => {
  it('ignores the daily limit (50 by default) but delays what exceeds 100 forwards an hour', async () => {
    const alice = await member();
    const there = await external();
    await redirect(alice.userId, alice.address, there.address, false);
    // Stalwart n'accepte que dix messages par connexion.
    const batches = await Promise.all(
      Array.from({ length: 21 }, () => inbound(alice.address, Array<string>(5).fill('série'))),
    );
    expect(batches.flat()).toEqual(Array<number>(105).fill(250));
    // Compté au journal : relire ces messages en boucle dépasserait la limite de l'autre serveur.
    const count = (event: string, word: string) =>
      world.newgate
        .logs()
        .split('\n')
        .filter((l) => l.includes(event) && l.includes(word)).length;
    await expect.poll(() => count('delivery.delivered', there.address), WAIT).toBe(100);
    await expect.poll(() => count('delivery.rate-limit-exceeded', ''), WAIT).toBe(5);

    // La limite est par compte, et ne touche pas ce que la personne écrit elle-même.
    const bob = await member();
    await redirect(bob.userId, bob.address, there.address, false);
    await inbound(bob.address, ['autre compte']);
    await expect.poll(() => count('delivery.delivered', there.address), WAIT).toBe(101);
  });
});
