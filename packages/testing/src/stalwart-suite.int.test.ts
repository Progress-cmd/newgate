import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { plainAuth, smtpCommand, smtpData, smtpReply, WireClient } from './mail-wire.ts';
import {
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
} from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';
import { JMAP_CAPABILITY, MAIL_SCOPE, openMailAccount } from './stalwart-mail.ts';

/*
 * Faits 52 à 55 de Stalwart 1.2.4 (docs/notes/stalwart-1.2.md), base de la suite de Mail : réponse
 * d'absence, conversations, texte mis en forme, invitations. Une montée de version qui en casse un
 * rouvre la décision.
 */

const VACATION = 'urn:ietf:params:jmap:vacationresponse';
const WAIT = { timeout: 20_000, interval: 500 };
/** Délai laissé à une réponse qui ne doit pas partir. */
const SILENCE_MS = 5_000;
const DAY = 86_400_000;
/** Chaîne que les règles antispam classent toujours indésirable, dans l'objet. */
const GTUBE = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';

type Args = Record<string, unknown>;
type Response = [string, Args, string];

let issuer: TestIssuer;
let server: StalwartTestServer & StalwartMailPorts;
beforeAll(async () => {
  issuer = await createTestIssuer({ publicUrl: MAIL_TEST_ISSUER_URL });
  server = await startStalwartTestServer({ issuer, mail: true });
}, 300_000);
afterAll(async () => {
  await server.stop();
  await issuer.stop();
});

async function person() {
  const userId = randomUUID();
  const account = await openMailAccount(server, issuer, userId);
  const authorization = async () =>
    `Bearer ${await issuer.sign({ sub: userId, aud: 'newgate-stalwart', scope: MAIL_SCOPE.mail, client_id: 'newgate-core' })}`;
  const session = (await (
    await fetch(`${server.baseUrl}/jmap/session`, {
      headers: { authorization: await authorization() },
    })
  ).json()) as { primaryAccounts: Record<string, string> };
  const accountId = session.primaryAccounts[JMAP_CAPABILITY.mail] ?? '';
  const call = async (method: string, args: Args): Promise<Response> => {
    const response = await fetch(server.jmapUrl, {
      method: 'POST',
      headers: { authorization: await authorization(), 'content-type': 'application/json' },
      body: JSON.stringify({
        using: [JMAP_CAPABILITY.core, JMAP_CAPABILITY.mail, VACATION],
        methodCalls: [[method, { accountId, ...args }, 'c']],
      }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`JMAP ${String(response.status)}: ${text}`);
    const [answer] = (JSON.parse(text) as { methodResponses: Response[] }).methodResponses;
    if (answer === undefined) throw new Error(text);
    return answer;
  };
  const folders = async () => {
    const [, args] = await call('Mailbox/get', { ids: null, properties: ['role'] });
    const list = args.list as { id: string; role: string | null }[];
    return (role: string) => list.find((box) => box.role === role)?.id ?? '';
  };
  /** Crée un message et le rend tel que Stalwart l'a écrit. */
  const write = async (box: string, args: Args) => {
    const [, set] = await call('Email/set', {
      create: {
        m: {
          mailboxIds: { [box]: true },
          from: [{ email: account.address }],
          to: [{ email: account.address }],
          subject: 'essai',
          bodyValues: { t: { value: 'bonjour' } },
          textBody: [{ partId: 't', type: 'text/plain' }],
          ...args,
        },
      },
    });
    const made = (set.created as Record<string, { id: string; blobId: string }> | null)?.m;
    if (made === undefined) throw new Error(JSON.stringify(set));
    const raw = async () =>
      (
        await fetch(
          `${server.baseUrl}/jmap/download/${accountId}/${made.blobId}/m.eml?accept=message/rfc822`,
          { headers: { authorization: await authorization() } },
        )
      ).text();
    return { id: made.id, raw };
  };
  return { ...account, call, folders, write };
}
type Person = Awaited<ReturnType<typeof person>>;

const message = (from: string, to: string, subject: string, extra: string[] = []) =>
  [
    `From: <${from}>`,
    `To: <${to}>`,
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@externe.test>`,
    `Date: ${new Date().toUTCString()}`,
    ...extra,
    '',
    'Bonjour.',
    '',
  ].join('\r\n');

/** Envoi par un compte du serveur (465), pour lire la réponse dans sa boîte. */
async function submit(from: Person, to: string, raw: string) {
  const client = await WireClient.tls(server.submissionPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO client.test');
    await smtpCommand(client, `AUTH PLAIN ${plainAuth(from.address, from.password)}`);
    await smtpCommand(client, `MAIL FROM:<${from.address}>`);
    await smtpCommand(client, `RCPT TO:<${to}>`);
    expect((await smtpData(client, raw)).code).toBe(250);
  } finally {
    client.close();
  }
}

/** Dépôt anonyme sur le 25 : le seul chemin que l'antispam regarde. */
async function deliver(from: string, to: string, raw: string) {
  const client = await WireClient.tcp(server.smtpPort);
  try {
    await smtpReply(client);
    await smtpCommand(client, 'EHLO mx.externe.test');
    await smtpCommand(client, `MAIL FROM:<${from}>`);
    await smtpCommand(client, `RCPT TO:<${to}>`);
    expect((await smtpData(client, raw)).code).toBe(250);
  } finally {
    client.close();
  }
}

const line = (raw: string, name: string) =>
  new RegExp(`^${name}: ?(.*?)\\r?$`, 'm').exec(raw)?.[1] ?? '';
const iso = (offset: number) => new Date(Date.now() + offset).toISOString().replace(/\.\d+Z$/, 'Z');

describe('fait 52 : réponse d’absence', () => {
  it('is refused without its permissions, then answers people only, once', async () => {
    const alice = await person();
    const alias = `pro@${server.technicalDomain}`;
    const configure = (permissions: Args) =>
      server.applyPlan(
        [
          {
            '@type': 'upsert',
            object: 'Domain',
            matchOn: ['name'],
            value: { dom: { name: server.technicalDomain } },
          },
          {
            '@type': 'upsert',
            object: 'Account',
            matchOn: ['name'],
            value: {
              a: {
                '@type': 'User',
                name: alice.userId,
                aliases: { 0: { name: 'pro', domainId: '#dom', enable: true } },
                permissions,
              },
            },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join('\n'),
      );
    // Le rôle `user` donne ces deux permissions (D-109) : les retirer montre qu'elles commandent.
    // Ni création, ni suppression à accorder : l'objet unique existe toujours.
    await configure({
      '@type': 'Merge',
      disabledPermissions: { jmapVacationResponseGet: true, jmapVacationResponseUpdate: true },
    });
    expect(await alice.call('VacationResponse/get', { ids: null })).toMatchObject([
      'error',
      { type: 'forbidden' },
      'c',
    ]);
    await configure({ '@type': 'Inherit' });
    // Les règles antispam se chargent quelques secondes après le démarrage (fait 42).
    await new Promise((resolve) => setTimeout(resolve, SILENCE_MS));

    const absent = async (value: Args) => {
      const [, args] = await alice.call('VacationResponse/set', {
        update: {
          singleton: {
            isEnabled: true,
            fromDate: iso(-DAY),
            toDate: iso(DAY),
            subject: 'Absent',
            textBody: 'De retour lundi.',
            ...value,
          },
        },
      });
      expect(args.updated, JSON.stringify(args)).toHaveProperty('singleton');
    };
    const answers = async (who: Person) =>
      (await who.rawMessages()).filter((raw) => line(raw, 'Subject') === 'Absent');

    const people = await Promise.all(Array.from({ length: 6 }, () => person()));
    const [bob, list, robot, copied, spammer, early] = people as [
      Person,
      Person,
      Person,
      Person,
      Person,
      Person,
    ];

    await absent({});
    await submit(bob, alias, message(bob.address, alias, 'question'));
    await expect.poll(async () => (await answers(bob)).length, WAIT).toBe(1);
    const [answer = ''] = await answers(bob);
    // Elle part de l'adresse à qui l'on a écrit, pas de l'adresse technique.
    expect(line(answer, 'From')).toContain(alias);
    expect(line(answer, 'Return-Path')).toBe('<>');
    expect(line(answer, 'Auto-Submitted')).toBe('auto-replied');

    await submit(bob, alias, message(bob.address, alias, 'relance'));
    await submit(list, alias, message(list.address, alias, 'liste', ['List-Id: <l.test>']));
    const auto = ['Auto-Submitted: auto-generated'];
    await submit(robot, alias, message(robot.address, alias, 'robot', auto));
    await submit(copied, alias, message(copied.address, 'autre@ailleurs.test', 'copie cachée'));
    await deliver(spammer.address, alias, message(spammer.address, alias, GTUBE));
    await new Promise((resolve) => setTimeout(resolve, SILENCE_MS));
    expect(await answers(bob)).toHaveLength(1);
    for (const who of [list, robot, copied, spammer]) expect(await answers(who)).toEqual([]);

    // Contrôle : hors indésirables, le même chemin anonyme reçoit bien une réponse.
    await deliver(spammer.address, alias, message(spammer.address, alias, 'ordinaire'));
    await expect.poll(async () => (await answers(spammer)).length, WAIT).toBe(1);

    await absent({ fromDate: iso(DAY), toDate: iso(2 * DAY) });
    await submit(early, alias, message(early.address, alias, 'trop tôt'));
    await new Promise((resolve) => setTimeout(resolve, SILENCE_MS));
    expect(await answers(early)).toEqual([]);

    // Une absence réenregistrée répond de nouveau à qui avait déjà eu une réponse.
    await absent({});
    await submit(bob, alias, message(bob.address, alias, 'encore'));
    await expect.poll(async () => (await answers(bob)).length, WAIT).toBe(2);
  });
});

describe('fait 53 : conversations', () => {
  it('groups a folder by thread, while a thread spans every folder', async () => {
    const me = await person();
    const box = await me.folders();
    const at = (day: number) => ({ receivedAt: `2026-01-0${String(day)}T10:00:00Z` });
    const reply = { references: ['a1@x.test'], inReplyTo: ['a1@x.test'] };
    const first = await me.write(box('inbox'), {
      subject: 'Projet',
      messageId: ['a1@x.test'],
      ...at(1),
    });
    const sent = await me.write(box('sent'), { subject: 'Re: Projet', ...reply, ...at(2) });
    const last = await me.write(box('inbox'), { subject: 'Re: Projet', ...reply, ...at(3) });
    const trashed = await me.write(box('trash'), { subject: 'Re: Projet', ...reply, ...at(4) });
    // Même objet, sans lien : une autre conversation.
    const other = await me.write(box('inbox'), { subject: 'Projet', ...at(5) });

    const query = async (args: Args) => {
      const [, result] = await me.call('Email/query', {
        filter: { inMailbox: box('inbox') },
        sort: [{ property: 'receivedAt', isAscending: false }],
        calculateTotal: true,
        ...args,
      });
      return { ids: result.ids, total: result.total };
    };
    const grouped = { ids: [other.id, last.id], total: 2 };
    await expect.poll(() => query({ collapseThreads: true }), WAIT).toEqual(grouped);
    expect((await query({})).total).toBe(3);
    const second = { ids: [last.id], total: 2 };
    expect(await query({ collapseThreads: true, position: 1, limit: 1 })).toEqual(second);

    const [, email] = await me.call('Email/get', { ids: [last.id], properties: ['threadId'] });
    const [{ threadId } = { threadId: '' }] = email.list as { threadId: string }[];
    const [, thread] = await me.call('Thread/get', { ids: [threadId] });
    // Corbeille comprise : à l'appli de l'écarter.
    expect(thread.list).toEqual([
      { id: threadId, emailIds: [first.id, sent.id, last.id, trashed.id] },
    ]);
  });
});

describe('fait 54 : texte mis en forme', () => {
  it('writes the text and the HTML as alternatives', async () => {
    const me = await person();
    const box = await me.folders();
    const made = await me.write(box('drafts'), {
      bodyValues: { t: { value: 'gras' }, h: { value: '<p><strong>gras</strong></p>' } },
      htmlBody: [{ partId: 'h', type: 'text/html' }],
    });
    const raw = await made.raw();
    expect(raw).toContain('Content-Type: multipart/alternative');
    expect(raw.indexOf('text/plain')).toBeGreaterThan(0);
    expect(raw.indexOf('text/html')).toBeGreaterThan(raw.indexOf('text/plain'));
  });
});

describe('fait 55 : réponse à une invitation', () => {
  it('keeps the method of a calendar part placed beside the text', async () => {
    const me = await person();
    const box = await me.folders();
    const made = await me.write(box('drafts'), {
      textBody: undefined,
      bodyValues: { t: { value: 'Accepté' }, c: { value: 'BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\n' } },
      bodyStructure: {
        type: 'multipart/alternative',
        subParts: [
          { partId: 't', type: 'text/plain' },
          { partId: 'c', type: 'text/calendar; method=REPLY' },
        ],
      },
    });
    const raw = await made.raw();
    expect(raw).toContain('Content-Type: multipart/alternative');
    expect(raw).toMatch(/Content-Type: text\/calendar; method=REPLY/);
  });
});
