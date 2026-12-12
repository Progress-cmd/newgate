// Plafonds d'envoi (D-78) de bout en bout : plan d'`admin mail-addresses` appliqué à un vrai
// Stalwart, mesuré depuis un client SMTP et en JMAP (le chemin du webmail).
import { randomUUID } from 'node:crypto';
import { aliasPlan, type MailUser } from '@newgate/core/admin/mail-addresses';
import { PLANS } from '@newgate/module-tenancy';
import {
  type MailWorld,
  plainAuth,
  smtpCommand,
  smtpData,
  smtpReply,
  startMailWorld,
  WireClient,
} from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let world: MailWorld;
const MIB = 1024 * 1024;

const limitsOf = (plan: keyof typeof PLANS) => ({
  sendPerDay: PLANS[plan].mailSendPerDay,
  maxMessageMb: PLANS[plan].mailMaxMessageMb,
});
const users: Record<string, MailUser> = {
  libre: { userId: randomUUID(), ...limitsOf('free') },
  webmail: { userId: randomUUID(), ...limitsOf('free') },
  pro: { userId: randomUUID(), ...limitsOf('pro') },
  suspendu: { userId: randomUUID(), ...limitsOf('pro'), sendPerDay: 0 },
};
/** Compte ouvert après le dernier déploiement : aucun plafond déclaré pour lui. */
const nouveau = randomUUID();

const idOf = (name: string) => users[name]?.userId ?? '';
const addressOf = (name: string) => `${name}@newgate.test`;

beforeAll(async () => {
  world = await startMailWorld();
  await world.dns.set('puits.test', `@ 5 IN MX 10 ${world.mailpit.smtpHost}.`);
  for (const id of [...Object.values(users).map((u) => u.userId), nouveau]) {
    await world.newgate.account(id);
  }
  const { ndjson, missing } = aliasPlan(
    {
      technicalDomain: world.newgate.domain,
      domains: ['newgate.test'],
      addresses: {
        ...Object.fromEntries(Object.keys(users).map((name) => [name, [addressOf(name)]])),
        libre: [addressOf('libre'), 'autre@newgate.test'],
      },
    },
    new Map(Object.entries(users)),
  );
  expect(missing).toEqual([]);
  await world.newgate.applyPlan(ndjson);
}, 600_000);

afterAll(async () => {
  await world.close();
}, 120_000);

interface Submission {
  mailFrom: number;
  rcpts: number[];
  data: number | null;
}

/** Envoi par le port 465 ; DATA seulement si un destinataire est accepté. */
async function send(
  from: string,
  userId: string,
  rcpts: readonly string[],
  opts: { subject?: string; bytes?: number } = {},
): Promise<Submission> {
  const { password } = await world.newgate.account(userId);
  const smtp = await WireClient.tls(world.newgate.submissionPort);
  try {
    expect((await smtpReply(smtp)).code).toBe(220);
    await smtpCommand(smtp, 'EHLO client.test');
    expect((await smtpCommand(smtp, `AUTH PLAIN ${plainAuth(from, password)}`)).code).toBe(235);
    const mailFrom = (await smtpCommand(smtp, `MAIL FROM:<${from}>`)).code;
    if (mailFrom !== 250) return { mailFrom, rcpts: [], data: null };
    const codes: number[] = [];
    for (const rcpt of rcpts) codes.push((await smtpCommand(smtp, `RCPT TO:<${rcpt}>`)).code);
    if (!codes.includes(250)) return { mailFrom, rcpts: codes, data: null };
    const line = `${'x'.repeat(74)}\r\n`;
    const message = [
      `From: <${from}>`,
      `Subject: ${opts.subject ?? 'essai'}`,
      `Message-ID: <${randomUUID()}@newgate.test>`,
      '',
      line.repeat(Math.ceil((opts.bytes ?? 76) / line.length)),
    ].join('\r\n');
    return { mailFrom, rcpts: codes, data: (await smtpData(smtp, message)).code };
  } finally {
    smtp.close();
  }
}

const sink = (count: number, tag: string) =>
  Array.from({ length: count }, (_, i) => `${tag}-${String(i + 1)}@puits.test`);

type MethodResponse = [string, Record<string, unknown>, string];

/** Soumission JMAP, comme le webmail ; rend la soumission créée, ou l'erreur. */
async function submitJmap(name: string, rcpts: readonly string[], subject: string) {
  const authorization = `Bearer ${await world.issuer.sign({
    sub: idOf(name),
    aud: 'newgate-stalwart',
    scope: 'urn:ietf:params:oauth:scope:mail',
    client_id: 'newgate-core',
  })}`;
  const session = (await (
    await fetch(`${world.newgate.baseUrl}/jmap/session`, { headers: { authorization } })
  ).json()) as { primaryAccounts: Record<string, string> };
  const accountId = session.primaryAccounts['urn:ietf:params:jmap:mail'];
  const call = async (methodCalls: unknown[]) => {
    const response = await fetch(world.newgate.jmapUrl, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        using: [
          'urn:ietf:params:jmap:core',
          'urn:ietf:params:jmap:mail',
          'urn:ietf:params:jmap:submission',
        ],
        methodCalls,
      }),
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { methodResponses: MethodResponse[] }).methodResponses;
  };
  const [drafts, identities] = await call([
    ['Mailbox/query', { accountId, filter: { role: 'drafts' } }, 'm'],
    ['Identity/get', { accountId, ids: null }, 'i'],
  ]);
  const draftsId = (drafts?.[1].ids as string[])[0] ?? '';
  const identityId = (identities?.[1].list as { id: string; email: string }[]).find(
    (i) => i.email === addressOf(name),
  )?.id;
  const [, set] = await call([
    [
      'Email/set',
      {
        accountId,
        create: {
          e: {
            mailboxIds: { [draftsId]: true },
            from: [{ email: addressOf(name) }],
            to: rcpts.map((email) => ({ email })),
            subject,
            bodyValues: { b: { value: 'Bonjour.' } },
            textBody: [{ partId: 'b', type: 'text/plain' }],
          },
        },
      },
      'e',
    ],
    ['EmailSubmission/set', { accountId, create: { s: { identityId, emailId: '#e' } } }, 's'],
  ]);
  const created = (set?.[1].created as Record<string, { id: string }> | undefined)?.s;
  if (!created) {
    return {
      error: (set?.[1].notCreated as Record<string, { type: string }> | undefined)?.s?.type,
    };
  }
  const [got] = await call([
    ['EmailSubmission/get', { accountId, ids: [created.id], properties: ['deliveryStatus'] }, 'g'],
  ]);
  const { deliveryStatus } = (
    got?.[1].list as { deliveryStatus: Record<string, { delivered: string }> }[]
  )[0] ?? { deliveryStatus: {} };
  // `smtpReply` change de format une fois le message remis : seul `delivered` est stable.
  return { delivered: rcpts.map((r) => deliveryStatus[r]?.delivered) };
}

async function sunk(subject: string): Promise<boolean> {
  return (await world.mailpit.messages()).some((m) => m.includes(subject));
}

describe('destinataires par jour (mailSendPerDay)', () => {
  it('refuses the 51st recipient of the day of the free plan over SMTP, whatever the address used', async () => {
    const first = await send(addressOf('libre'), idOf('libre'), sink(51, 'a'));
    expect(first.rcpts.slice(0, 50)).toEqual(Array.from({ length: 50 }, () => 250));
    expect(first.rcpts[50]).toBeGreaterThanOrEqual(400);
    expect(first.data).toBe(250);

    // Une autre session, une autre adresse du même compte : même compteur, rien n'est accepté.
    const again = await send('autre@newgate.test', idOf('libre'), sink(1, 'b'));
    expect(again.rcpts[0]).toBeGreaterThanOrEqual(400);
    expect(again.data).toBeNull();
  }, 120_000);

  it('refuses it in JMAP too, and queues nothing', async () => {
    const accepted = `accepté ${randomUUID()}`.replace('é', 'e');
    const ok = await submitJmap('webmail', sink(50, 'c'), accepted);
    expect(ok.delivered).toHaveLength(50);
    for (const status of ok.delivered ?? []) expect(['queued', 'yes']).toContain(status);
    const refused = `refuse ${randomUUID()}`;
    const over = await submitJmap('webmail', sink(1, 'd'), refused);
    expect(over.delivered).toEqual(['no']);
    await expect.poll(() => sunk(accepted), { timeout: 60_000, interval: 1_000 }).toBe(true);
    expect(await sunk(refused)).toBe(false);
  }, 120_000);

  it('gives the pro plan its own limit, and at most 100 recipients per message', async () => {
    const { rcpts } = await send(addressOf('pro'), idOf('pro'), sink(101, 'e'));
    expect(rcpts.slice(0, 100)).toEqual(Array.from({ length: 100 }, () => 250));
    expect(rcpts[100]).toBeGreaterThanOrEqual(400);
  }, 120_000);

  it('gives an account opened since the last deployment the lowest limit', async () => {
    const from = `${nouveau}@${world.newgate.domain}`;
    const { rcpts } = await send(from, nouveau, sink(51, 'f'));
    expect(rcpts[49]).toBe(250);
    expect(rcpts[50]).toBeGreaterThanOrEqual(400);
  }, 120_000);
});

describe('taille d’un message (mailMaxMessageMb)', () => {
  it('refuses 11 MiB to the free plan and takes it from the pro plan', async () => {
    const libre = { ...users.libre, userId: randomUUID() };
    await world.newgate.account(libre.userId);
    const from = `${libre.userId}@${world.newgate.domain}`;
    expect((await send(from, libre.userId, sink(1, 'g'), { bytes: 11 * MIB })).data).toBe(552);
    expect((await send(from, libre.userId, sink(1, 'g'), { bytes: 9 * MIB })).data).toBe(250);
    const pro = await send(addressOf('pro'), idOf('pro'), sink(1, 'g'), { bytes: 11 * MIB });
    expect(pro.data).toBe(250);
  }, 120_000);

  it('keeps taking 11 MiB from another server', async () => {
    const smtp = await WireClient.tcp(world.newgate.smtpPort);
    try {
      await smtpReply(smtp);
      await smtpCommand(smtp, 'EHLO client.autre.test');
      await smtpCommand(smtp, 'MAIL FROM:<x@autre.test>');
      expect((await smtpCommand(smtp, `RCPT TO:<${addressOf('pro')}>`)).code).toBe(250);
      const line = `${'x'.repeat(74)}\r\n`;
      const message = `From: <x@autre.test>\r\nSubject: gros\r\nMessage-ID: <${randomUUID()}@autre.test>\r\n\r\n${line.repeat(Math.ceil((11 * MIB) / line.length))}`;
      expect((await smtpData(smtp, message)).code).toBe(250);
    } finally {
      smtp.close();
    }
  }, 120_000);
});

describe('compte suspendu', () => {
  it('cannot send any more, over SMTP nor in JMAP', async () => {
    const smtp = await send(addressOf('suspendu'), idOf('suspendu'), sink(1, 'h'));
    expect(smtp).toEqual({ mailFrom: 550, rcpts: [], data: null });
    expect(await submitJmap('suspendu', sink(1, 'h'), 'x')).toEqual({ error: 'forbiddenMailFrom' });
  }, 60_000);
});
