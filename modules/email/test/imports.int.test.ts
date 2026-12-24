// Import d'anciennes boîtes contre un vrai Stalwart et Postgres (D-106) : tri gardé, aucun doublon, même
// après une panne, messages déjà arrivés par le renvoi automatique, annulation, bornes et isolation.
import { randomBytes, randomUUID } from 'node:crypto';
import { CAPABILITIES, type MailApi, NotFoundError } from '@newgate/module-mail';
import { newId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createEmailImports,
  createEmailModule,
  type EmailApi,
  fingerprintOf,
  type ImportContext,
  ImportClosedError,
  ImportOpenError,
  type ImportsApi,
  ImportQuotaError,
  ImportSettlingError,
  InvalidBatchError,
  MessageTooLargeError,
  UploadBudgetError,
} from '../src/index.ts';
import { CONTENT, type EmailFixture, startEmailFixture } from './support.ts';

let f: EmailFixture;
let email: EmailApi;
let imports: ImportsApi;

const MIB = 2 ** 20;

beforeAll(async () => {
  f = await startEmailFixture();
  email = createEmailModule({ mail: f.mail, ...CONTENT });
  imports = createEmailImports({ db: f.db, mail: f.mail });
}, 300_000);
afterAll(async () => {
  await f.close();
});

type Person = ImportContext & { displayName: string; locale: 'fr' };
const person = (changes: Partial<Person> = {}): Person => ({
  ...f.user(),
  displayName: 'Alice',
  locale: 'fr',
  maxMessageBytes: MIB,
  maxImportBytes: 100 * MIB,
  ...changes,
});

const raw = (subject: string, extra: string[] = [], body = 'Bonjour.') =>
  [
    ...extra,
    'From: Paul <paul@autre.test>',
    'To: moi@ancienne.test',
    `Subject: ${subject}`,
    ...(extra.some((line) => line.startsWith('Message-ID'))
      ? []
      : [`Message-ID: <${randomUUID()}@autre.test>`]),
    'Date: Tue, 03 Mar 2015 09:30:00 +0100',
    '',
    body,
    '',
  ].join('\r\n');

interface Entry {
  raw: string;
  mailboxIds: string[];
  receivedAt?: string;
  seen?: boolean;
  flagged?: boolean;
  answered?: boolean;
}
const DATE = '2015-03-03T08:30:05Z';

function batch(entries: readonly Entry[]): ReadableStream<Uint8Array> {
  const messages = entries.map((entry) => Buffer.from(entry.raw));
  const header = Buffer.from(
    JSON.stringify({
      messages: entries.map((entry, i) => ({
        receivedAt: DATE,
        ...entry,
        raw: undefined, // absent du JSON
        size: messages[i]?.length,
      })),
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return new Response(Buffer.concat([length, header, ...messages]))
    .body as ReadableStream<Uint8Array>;
}

const box = async (ctx: Person, role: string) => {
  const found = (await email.listMailboxes(ctx)).find((m) => m.role === role);
  if (found === undefined) throw new Error(role);
  return found.id;
};
const inside = async (ctx: Person, mailboxId: string) =>
  (await email.listMessages(ctx, { mailboxId })).items;

/** Message reçu, tel que le renvoi automatique le pose. */
async function receive(ctx: Person, message: string) {
  const { blobId } = await f.mail.uploadBlob(
    ctx,
    'mail',
    new Response(message).body as ReadableStream<Uint8Array>,
    'message/rfc822',
    MIB,
  );
  await f.mail.jmap(
    ctx,
    'mail',
    [CAPABILITIES.core, CAPABILITIES.mail],
    [
      [
        'Email/import',
        { emails: { a: { blobId, mailboxIds: { [await box(ctx, 'inbox')]: true } } } },
        'i',
      ],
    ],
  );
}

describe('import', () => {
  it('keeps folders, date and state, and marks the sender as not verified', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const work = await email.createMailbox(alice, 'Travail');
    const { id } = await imports.startImport(alice);
    const gmail =
      'Authentication-Results: mx.google.test;\r\n\tdkim=pass header.d=autre.test;\r\n\tdmarc=pass';
    expect(
      await imports.importBatch(
        alice,
        id,
        batch([
          {
            raw: raw('facture', [gmail]),
            mailboxIds: [inbox, work.id],
            seen: true,
            flagged: true,
            answered: true,
          },
          { raw: raw('non lu'), mailboxIds: [work.id], receivedAt: '2016-01-02T03:04:05Z' },
        ]),
      ),
    ).toEqual(['imported', 'imported']);

    const items = await inside(alice, work.id);
    expect(items).toMatchObject([
      { subject: 'non lu', seen: false, receivedAt: '2016-01-02T03:04:05Z' },
      { subject: 'facture', seen: true, flagged: true, answered: true, receivedAt: DATE },
    ]);
    expect(items[1]?.mailboxIds.toSorted()).toEqual([inbox, work.id].toSorted());
    const opened = await email.getMessage(alice, items[1]?.id ?? '');
    expect(opened.senderVerified).toBeNull();
    expect(opened.text).toContain('Bonjour.');

    expect(await imports.finishImport(alice, id)).toMatchObject({
      state: 'done',
      imported: 2,
      existing: 0,
      refused: 0,
    });
    expect(await imports.listImports(alice)).toMatchObject([{ id, state: 'done' }]);
    await expect(
      imports.importBatch(alice, id, batch([{ raw: raw('x'), mailboxIds: [inbox] }])),
    ).rejects.toBeInstanceOf(ImportClosedError);
  });

  it('creates nothing twice: same batch sent again, twins in a batch, second import of the file', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const [a, b] = [raw('un'), raw('deux').replace(/Message-ID:.*\r\n/, '')];
    const entries = [a, b, a].map((message) => ({ raw: message, mailboxIds: [inbox] }));
    const first = await imports.startImport(alice);
    for (let i = 0; i < 2; i++) {
      expect(await imports.importBatch(alice, first.id, batch(entries))).toEqual([
        'imported',
        'imported',
        'imported',
      ]);
    }
    expect(await inside(alice, inbox)).toHaveLength(2);
    const prints = [a, b, 'autre'].map((m) => fingerprintOf(Buffer.from(m)));
    expect((await imports.knownMessages(alice, first.id, prints)).toSorted()).toEqual(
      prints.slice(0, 2).toSorted(),
    );
    await imports.finishImport(alice, first.id);

    // « deux » n'a pas de Message-ID : seule son empreinte le fait reconnaître.
    const second = await imports.startImport(alice);
    expect(await imports.importBatch(alice, second.id, batch(entries))).toEqual([
      'existing',
      'existing',
      'existing',
    ]);
    expect(await inside(alice, inbox)).toHaveLength(2);
    // Un message détruit depuis revient avec un nouvel import.
    const gone = (await inside(alice, inbox)).find((m) => m.subject === 'deux');
    await email.deleteMessage(alice, gone?.id ?? '');
    await email.deleteMessage(alice, gone?.id ?? '', { permanent: true });
    await imports.finishImport(alice, second.id);
    const third = await imports.startImport(alice);
    expect(await imports.importBatch(alice, third.id, batch(entries.slice(0, 2)))).toEqual([
      'existing',
      'imported',
    ]);
  });

  it('recognises what automatic forwarding already brought, and leaves it when cancelled', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const message = ['Message-ID: <deja@autre.test>'];
    await receive(alice, raw('déjà là', ['Received: from gmail', ...message]));
    const { id } = await imports.startImport(alice);
    expect(
      await imports.importBatch(
        alice,
        id,
        batch([
          { raw: raw('déjà là', message), mailboxIds: [inbox] },
          { raw: raw('ancien'), mailboxIds: [inbox] },
        ]),
      ),
    ).toEqual(['existing', 'imported']);
    expect(await imports.cancelImport(alice, id)).toMatchObject({
      state: 'cancelled',
      imported: 0,
      kept: 0,
    });
    expect((await inside(alice, inbox)).map((m) => m.subject)).toEqual(['déjà là']);
  });

  it('takes the good messages of a batch and counts the unreadable ones', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const { id } = await imports.startImport(alice);
    const outcomes = await imports.importBatch(
      alice,
      id,
      batch([
        { raw: '\r\n', mailboxIds: [inbox] },
        { raw: raw('bon'), mailboxIds: [inbox] },
      ]),
    );
    expect(outcomes[1]).toBe('imported');
    expect((await imports.getImport(alice, id)).imported).toBeGreaterThanOrEqual(1);
    expect((await inside(alice, inbox)).map((m) => m.subject)).toContain('bon');
  });
});

describe('panne', () => {
  /** Mail dont l'import aboutit dans Stalwart, mais dont la réponse se perd. */
  const losing = (state: { lose: 'response' | 'request' | null }): MailApi => ({
    ...f.mail,
    async jmap(ctx, scope, using, calls, opts) {
      const importing = JSON.stringify(calls).startsWith('[["Email/import"');
      if (importing && state.lose === 'request') throw new Error('coupure');
      const answer = await f.mail.jmap(ctx, scope, using, calls, opts);
      if (importing && state.lose === 'response') throw new Error('coupure');
      return answer;
    },
  });

  it.each(['response', 'request'] as const)(
    'finds out what happened to a batch: lost %s',
    async (lose) => {
      const alice = person();
      const inbox = await box(alice, 'inbox');
      const state: { lose: typeof lose | null } = { lose };
      const mail = losing(state);
      const patient = createEmailImports({ db: f.db, mail });
      const { id } = await patient.startImport(alice);
      const entries = [raw('un'), raw('deux'), raw('trois')].map((message, i) => ({
        raw: message,
        mailboxIds: [inbox],
        receivedAt: i === 2 ? '2001-01-01T00:00:00Z' : DATE,
      }));
      await expect(patient.importBatch(alice, id, batch(entries))).rejects.toThrow('coupure');
      state.lose = null;
      // Trop tôt pour conclure : Stalwart pourrait encore travailler.
      await expect(patient.importBatch(alice, id, batch(entries))).rejects.toBeInstanceOf(
        ImportSettlingError,
      );
      await expect(patient.finishImport(alice, id)).rejects.toBeInstanceOf(ImportSettlingError);
      // core redémarré, une minute plus tard.
      const later = createEmailImports({ db: f.db, mail, settleMs: 0 });
      expect(await later.importBatch(alice, id, batch(entries))).toEqual([
        'imported',
        'imported',
        'imported',
      ]);
      expect(await inside(alice, inbox)).toHaveLength(3);
      expect(await later.finishImport(alice, id)).toMatchObject({ imported: 3 });
    },
  );
});

describe('annulation', () => {
  it('takes back what was added, except what was moved since, and can be stopped halfway', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const archive = await box(alice, 'archive');
    const stepwise = createEmailImports({ db: f.db, mail: f.mail, cancelStepMs: 0 });
    const { id } = await stepwise.startImport(alice);
    const entries = Array.from({ length: 520 }, (_, i) => ({
      raw: raw(`n${String(i)}`),
      mailboxIds: [inbox],
      receivedAt: new Date(Date.parse(DATE) + i * 1000).toISOString(),
    }));
    for (let i = 0; i < entries.length; i += 200) {
      await stepwise.importBatch(alice, id, batch(entries.slice(i, i + 200)));
    }
    await stepwise.finishImport(alice, id);
    const [moved, read] = await inside(alice, inbox);
    await email.updateMessage(alice, moved?.id ?? '', { mailboxId: archive });
    // Lu n'est pas déplacé : il repart.
    await email.updateMessage(alice, read?.id ?? '', { seen: true });

    expect(await stepwise.cancelImport(alice, id)).toMatchObject({ state: 'cancelling' });
    await expect(stepwise.startImport(alice)).rejects.toBeInstanceOf(ImportOpenError);
    expect(await stepwise.cancelImport(alice, id)).toMatchObject({
      state: 'cancelled',
      imported: 1,
      kept: 1,
    });
    expect(await stepwise.cancelImport(alice, id)).toMatchObject({ state: 'cancelled' });
    expect(await inside(alice, inbox)).toEqual([]);
    expect((await inside(alice, archive)).map((m) => m.id)).toEqual([moved?.id]);
    expect(await stepwise.startImport(alice)).toMatchObject({ state: 'running' });
  }, 120_000);
});

describe('bornes', () => {
  it('opens one import at a time', async () => {
    const alice = person();
    const [one, two] = await Promise.allSettled([
      imports.startImport(alice),
      imports.startImport(alice),
    ]);
    expect([one.status, two.status].toSorted()).toEqual(['fulfilled', 'rejected']);
    await expect(imports.startImport(alice)).rejects.toBeInstanceOf(ImportOpenError);
  });

  it('stops at the volume allowed, and gives it back once cancelled', async () => {
    const alice = person({ maxImportBytes: 5_000 });
    const inbox = await box(alice, 'inbox');
    const entry = () => ({ raw: raw('gros', [], 'x'.repeat(3_000)), mailboxIds: [inbox] });
    const { id } = await imports.startImport(alice);
    await imports.importBatch(alice, id, batch([entry()]));
    await expect(imports.importBatch(alice, id, batch([entry()]))).rejects.toBeInstanceOf(
      ImportQuotaError,
    );
    expect(await inside(alice, inbox)).toHaveLength(1);
    await imports.cancelImport(alice, id);
    const again = await imports.startImport(alice);
    expect(await imports.importBatch(alice, again.id, batch([entry()]))).toEqual(['imported']);
  });

  it('refuses a message too large, a broken batch and too much in an hour, creating nothing', async () => {
    const alice = person({ maxMessageBytes: 2_000 });
    const inbox = await box(alice, 'inbox');
    const { id } = await imports.startImport(alice);
    const big = { raw: raw('gros', [], 'x'.repeat(2_000)), mailboxIds: [inbox] };
    const small = { raw: raw('petit'), mailboxIds: [inbox] };
    await expect(imports.importBatch(alice, id, batch([small, big]))).rejects.toBeInstanceOf(
      MessageTooLargeError,
    );
    const whole = Buffer.from(await new Response(batch([small, small])).arrayBuffer());
    const cut = new Response(whole.subarray(0, -5)).body as ReadableStream<Uint8Array>;
    await expect(imports.importBatch(alice, id, cut)).rejects.toBeInstanceOf(InvalidBatchError);
    const slow = createEmailImports({ db: f.db, mail: f.mail, bytesPerHour: 100 });
    await expect(slow.importBatch(alice, id, batch([small]))).rejects.toBeInstanceOf(
      UploadBudgetError,
    );
    expect(await inside(alice, inbox)).toEqual([]);
  });

  it('refuse un message rangé à la fois dans la Corbeille et ailleurs, que la purge détruirait', async () => {
    const alice = person();
    const { id } = await imports.startImport(alice);
    const inbox = await box(alice, 'inbox');
    for (const role of ['trash', 'junk'] as const) {
      const purged = await box(alice, role);
      const entry = (mailboxIds: string[]) => batch([{ raw: raw(role), mailboxIds }]);
      await expect(imports.importBatch(alice, id, entry([inbox, purged]))).rejects.toBeInstanceOf(
        InvalidBatchError,
      );
      expect(await imports.importBatch(alice, id, entry([purged]))).toEqual(['imported']);
    }
  });

  it('imports a message as large as the plan allows', async () => {
    const alice = person({ maxMessageBytes: 50 * MIB });
    const inbox = await box(alice, 'inbox');
    const { id } = await imports.startImport(alice);
    const body = randomBytes(18 * MIB)
      .toString('base64')
      .replace(/.{76}/g, '$&\r\n');
    const head = raw('énorme', ['Content-Transfer-Encoding: base64'], body);
    expect(
      await imports.importBatch(alice, id, batch([{ raw: head, mailboxIds: [inbox] }])),
    ).toEqual(['imported']);
  }, 60_000);

  // Origine de Stalwart : 1 000 fichiers ou 50 Mo par heure (plan : `Jmap`).
  it('goes past the hourly limits Stalwart has by default', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const { id } = await imports.startImport(alice);
    for (let i = 0; i < 6; i++) {
      const entries = Array.from({ length: 200 }, () => ({
        raw: raw('petit'),
        mailboxIds: [inbox],
      }));
      await imports.importBatch(alice, id, batch(entries));
    }
    expect(await imports.getImport(alice, id)).toMatchObject({ imported: 1_200 });
  }, 120_000);
});

describe('isolation', () => {
  it('answers Bob and Carol as for an import that does not exist, and changes nothing for Alice', async () => {
    const alice = person();
    const inbox = await box(alice, 'inbox');
    const secret = raw('privé');
    // Assez de dossiers pour que le dernier n'existe chez personne d'autre.
    let folder = await email.createMailbox(alice, 'S0');
    for (let i = 1; i < 6; i++) folder = await email.createMailbox(alice, `S${String(i)}`);
    const { id } = await imports.startImport(alice);
    await imports.importBatch(alice, id, batch([{ raw: secret, mailboxIds: [inbox] }]));
    for (const other of [person(), person({ tenantId: alice.tenantId })]) {
      await box(other, 'inbox');
      for (const target of [id, newId()]) {
        for (const attempt of [
          () => imports.getImport(other, target),
          () => imports.knownMessages(other, target, [fingerprintOf(Buffer.from(secret))]),
          () => imports.importBatch(other, target, batch([{ raw: secret, mailboxIds: [inbox] }])),
          () => imports.finishImport(other, target),
          () => imports.cancelImport(other, target),
        ]) {
          await expect(attempt(), attempt.toString()).rejects.toBeInstanceOf(NotFoundError);
        }
      }
      expect(await imports.listImports(other)).toEqual([]);
      const own = await imports.startImport(other);
      await expect(
        imports.importBatch(other, own.id, batch([{ raw: secret, mailboxIds: [folder.id] }])),
      ).rejects.toBeInstanceOf(NotFoundError);
      // Le même message chez quelqu'un d'autre n'est pas « déjà là ».
      expect(
        await imports.importBatch(
          other,
          own.id,
          batch([{ raw: secret, mailboxIds: [await box(other, 'inbox')] }]),
        ),
      ).toEqual(['imported']);
    }
    expect(await imports.getImport(alice, id)).toMatchObject({ state: 'running', imported: 1 });
  });

  it('keeps no subject, address nor folder name in the database', async () => {
    const alice = person();
    const folder = await email.createMailbox(alice, 'marqueur-dossier');
    const { id } = await imports.startImport(alice);
    await imports.importBatch(
      alice,
      id,
      batch([{ raw: raw('marqueur-objet'), mailboxIds: [folder.id] }]),
    );
    const { rows } = await f.db.withTenant(alice.tenantId, (tx) =>
      tx.execute(sql`select row_to_json(i) as item from email.import_items i`),
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toMatch(/marqueur|autre\.test/);
  });
});
