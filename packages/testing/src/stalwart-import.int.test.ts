import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imapCommand, imapQuote, WireClient } from './mail-wire.ts';
import {
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
} from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';
import { JMAP_CAPABILITY, MAIL_SCOPE, openMailAccount } from './stalwart-mail.ts';

/*
 * Faits 45 à 50 de Stalwart 1.2.4 (docs/notes/stalwart-1.2.md), base de l'import d'anciennes boîtes
 * (D-106). Une montée de version qui en casse un rouvre la décision.
 */

const WAIT = { timeout: 20_000, interval: 500 };
type Response = [string, Record<string, unknown>, string];
/** Chaîne que les règles antispam classent toujours indésirable, dans l'objet. */
const GTUBE = 'XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X';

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

async function reader() {
  const userId = randomUUID();
  const account = await openMailAccount(server, issuer, userId);
  const scope = `${MAIL_SCOPE.mail} ${MAIL_SCOPE.security}`;
  const authorization = `Bearer ${await issuer.sign({ sub: userId, aud: 'newgate-stalwart', scope, client_id: 'newgate-core' })}`;
  const session = (await (
    await fetch(`${server.baseUrl}/jmap/session`, { headers: { authorization } })
  ).json()) as { primaryAccounts: Record<string, string> };
  const accountId = session.primaryAccounts[JMAP_CAPABILITY.mail] ?? '';
  const call = async (method: string, args: Record<string, unknown>) => {
    const response = await fetch(server.jmapUrl, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        using: Object.values(JMAP_CAPABILITY),
        methodCalls: [[method, { accountId, ...args }, 'c']],
      }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`JMAP ${String(response.status)}: ${text}`);
    const [answer] = (JSON.parse(text) as { methodResponses: Response[] }).methodResponses;
    if (answer === undefined) throw new Error(text);
    return answer;
  };
  const upload = async (raw: string) => {
    const response = await fetch(`${server.baseUrl}/jmap/upload/${accountId}/`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'message/rfc822' },
      body: raw,
    });
    return ((await response.json()) as { blobId: string }).blobId;
  };
  const folder = async (name: string, parentId: string | null = null) => {
    const [, args] = await call('Mailbox/set', { create: { f: { name, parentId } } });
    const id = (args.created as Record<string, { id: string }> | undefined)?.f?.id;
    if (id === undefined) throw new Error(JSON.stringify(args));
    return id;
  };
  const inbox = async () => {
    const [, args] = await call('Mailbox/query', { filter: { role: 'inbox' } });
    return (args.ids as string[])[0] ?? '';
  };
  const put = (emails: Record<string, unknown>) => call('Email/import', { emails });
  const get = async (ids: string[] | null) => {
    const [, args] = await call('Email/get', {
      ids,
      properties: ['id', 'mailboxIds', 'keywords', 'receivedAt', 'size', 'blobId'],
    });
    return args.list as Record<string, unknown>[];
  };
  return { ...account, accountId, call, upload, folder, inbox, put, get };
}

const raw = (subject: string, extra: string[] = []) =>
  [
    ...extra,
    'From: Paul <paul@autre.test>',
    'To: moi@ancienne.test',
    `Subject: ${subject}`,
    `Message-ID: <${randomUUID()}@autre.test>`,
    'Date: Tue, 03 Mar 2015 09:30:00 +0100',
    '',
    'Bonjour.',
    '',
  ].join('\r\n');
const inside = (...ids: string[]) => Object.fromEntries(ids.map((id) => [id, true]));
const idOf = (args: Record<string, unknown>, key: string) =>
  (args.created as Record<string, { id: string }> | null | undefined)?.[key]?.id;

describe('fait 45 : un message importé dans plusieurs dossiers reste un seul message', () => {
  it('keeps its folders, its date and its state, in JMAP as in IMAP', async () => {
    const me = await reader();
    const work = await me.folder('Travail');
    const bills = await me.folder('Factures', work);
    const inbox = await me.inbox();
    const [, args] = await me.put({
      a: {
        blobId: await me.upload(raw('facture')),
        mailboxIds: inside(inbox, bills),
        keywords: { $seen: true, $flagged: true },
        receivedAt: '2015-03-03T08:30:05Z',
      },
    });
    const id = idOf(args, 'a') ?? '';
    expect(await me.get(null)).toMatchObject([
      {
        id,
        mailboxIds: inside(inbox, bills),
        keywords: { $seen: true, $flagged: true },
        receivedAt: '2015-03-03T08:30:05Z',
      },
    ]);

    const imap = await WireClient.tls(server.imapPort);
    try {
      await imap.until(/^\* OK/m);
      await imapCommand(imap, `LOGIN ${imapQuote(me.address)} ${imapQuote(me.password)}`);
      for (const box of ['INBOX', 'Travail/Factures']) {
        expect((await imapCommand(imap, `SELECT ${imapQuote(box)}`)).text).toContain('* 1 EXISTS');
        const { text } = await imapCommand(imap, 'FETCH 1 (FLAGS INTERNALDATE)');
        expect(text).toMatch(/3-Mar-2015 \d\d:30:05/);
        expect(text).toContain('\\Seen');
        expect(text).toContain('\\Flagged');
      }
    } finally {
      imap.close();
    }
  });
});

describe('fait 46 : importer n’est pas recevoir', () => {
  it('runs neither the rules of the user nor the spam filter, and changes no byte', async () => {
    const me = await reader();
    const inbox = await me.inbox();
    const elsewhere = await me.folder('Règle');
    const [, rule] = await me.call('x:MailRule/set', {
      create: {
        r: {
          name: 'tout',
          isEnabled: true,
          conditions: {
            matchAll: {
              0: {
                '@type': 'Header',
                header: 'From',
                operator: 'contains',
                values: { 'autre.test': true },
              },
            },
          },
          actions: { moveTo: inside(elsewhere) },
        },
      },
    });
    expect(idOf(rule, 'r'), JSON.stringify(rule)).toBeDefined();
    const message = raw(GTUBE);
    const [, args] = await me.put({
      a: { blobId: await me.upload(message), mailboxIds: inside(inbox) },
    });
    expect(await me.get([idOf(args, 'a') ?? ''])).toMatchObject([{ mailboxIds: inside(inbox) }]);
    expect(await me.rawMessages()).toEqual([message]);
  });
});

describe('fait 47 : importer deux fois', () => {
  it('creates a second message: NewGate has to recognise what it already imported', async () => {
    const me = await reader();
    const inbox = await me.inbox();
    const blobId = await me.upload(raw('double'));
    const emails = { a: { blobId, mailboxIds: inside(inbox) } };
    const [, first] = await me.put(emails);
    const [, second] = await me.put(emails);
    expect(idOf(first, 'a')).toBeDefined();
    expect(idOf(second, 'a')).toBeDefined();
    expect(await me.get(null)).toHaveLength(2);
  });

  it('gives the Message-ID of a message, but cannot search by it', async () => {
    const me = await reader();
    const message = raw('retrouvé');
    const messageId = /Message-ID: <([^>]+)>/.exec(message)?.[1] ?? '';
    const [, args] = await me.put({
      a: { blobId: await me.upload(message), mailboxIds: inside(await me.inbox()) },
    });
    const id = idOf(args, 'a');
    const search = async (header: string[]) =>
      (await me.call('Email/query', { filter: { header } }))[1].ids;
    // Une fois l'objet trouvé, le message est indexé.
    await expect.poll(() => search(['Subject', 'retrouvé']), WAIT).toEqual([id]);
    expect(await search(['Message-ID', messageId])).toEqual([]);
    const [, read] = await me.call('Email/get', { ids: null, properties: ['messageId'] });
    expect(read.list).toMatchObject([{ id, messageId: [messageId] }]);
  });
});

describe('fait 48 : bornes d’un lot', () => {
  it('imports the valid messages of a batch and names the others', async () => {
    const me = await reader();
    const inbox = await me.inbox();
    const [, args] = await me.put({
      good: { blobId: await me.upload(raw('bon')), mailboxIds: inside(inbox) },
      folder: { blobId: await me.upload(raw('dossier')), mailboxIds: inside('zzzz') },
      blob: { blobId: 'zzzz', mailboxIds: inside(inbox) },
      empty: { blobId: await me.upload(''), mailboxIds: inside(inbox) },
    });
    expect(idOf(args, 'good')).toBeDefined();
    expect(Object.keys(args.notCreated as object).sort()).toEqual(['blob', 'empty', 'folder']);
  });
});

describe('fait 49 : la purge de la corbeille', () => {
  // Celle de tous les comptes (`purgeAccounts`) est étalée au hasard sur cinq minutes.
  const purge = (accountId: string) => ({
    '@type': 'create',
    object: 'Task',
    value: { purge: { '@type': 'AccountMaintenance', maintenanceType: 'purge', accountId } },
  });
  const retention = (expungeTrashAfter: number) => ({
    '@type': 'update',
    object: 'DataRetention',
    value: { expungeTrashAfter },
  });
  const plan = (...lines: unknown[]) => lines.map((line) => JSON.stringify(line)).join('\n');

  it('counts from the arrival in the trash, and destroys a message filed elsewhere too', async () => {
    const me = await reader();
    const work = await me.folder('Travail');
    const role = async (name: string) => {
      const [, args] = await me.call('Mailbox/query', { filter: { role: name } });
      return (args.ids as string[])[0] ?? '';
    };
    const [trash, junk] = [await role('trash'), await role('junk')];
    const old = async (subject: string, ...boxes: string[]) => ({
      blobId: await me.upload(raw(subject)),
      mailboxIds: inside(...boxes),
      receivedAt: '2015-03-03T08:30:05Z',
    });
    const [, args] = await me.put({
      alone: await old('corbeille', trash),
      both: await old('corbeille et travail', trash, work),
      junk: await old('indésirable et travail', junk, work),
      safe: await old('travail', work),
    });
    const left = async () => (await me.get(null)).map((email) => email.id).sort();
    const all = ['alone', 'both', 'junk', 'safe'].map((key) => idOf(args, key)).sort();
    expect(await left()).toEqual(all);

    // Un mois de garde : un message de 2015 arrivé à l'instant reste.
    await server.applyPlan(plan(purge(me.accountId)));
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(await left()).toEqual(all);

    // Une seconde de garde : la même tâche efface les trois, « Travail » ou pas.
    await server.applyPlan(plan(retention(1_000), purge(me.accountId)));
    await expect.poll(left, WAIT).toEqual([idOf(args, 'safe')]);
  }, 120_000);
});

describe('fait 50 : deux fils qui n’en font plus qu’un', () => {
  it('changes the identifier of a message already there', async () => {
    const me = await reader();
    const inbox = await me.inbox();
    const thread = async (id: string, to?: string) =>
      me.put({
        m: {
          blobId: await me.upload(
            [
              'From: Paul <paul@autre.test>',
              `Subject: ${to === undefined ? '' : 'Re: '}sujet`,
              `Message-ID: <${id}@fil.test>`,
              ...(to === undefined
                ? []
                : [`In-Reply-To: <${to}@fil.test>`, `References: <${to}@fil.test>`]),
              '',
              'Bonjour.',
              '',
            ].join('\r\n'),
          ),
          mailboxIds: inside(inbox),
        },
      });
    const ids = async () => (await me.get(null)).map((email) => String(email.id));
    await thread('a');
    await thread('c', 'b');
    const before = await ids();
    await thread('b', 'a');
    // En tâche de fond, un instant après l'arrivée du message.
    await expect
      .poll(async () => {
        const after = await ids();
        return [after.length, before.filter((id) => !after.includes(id)).length];
      }, WAIT)
      .toEqual([3, 1]);
  });
});
