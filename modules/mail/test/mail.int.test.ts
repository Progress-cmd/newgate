import { type OutboxRelay } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccountDisabledError,
  ACCOUNT_PROVISIONED,
  AppPasswordLimitError,
  BlobTooLargeError,
  CAPABILITIES,
  ForbiddenCallError,
  NotFoundError,
} from '../src/index.ts';
import { DAV_URL, type MailFixture, startMailFixture } from './support.ts';

let f: MailFixture;
let relay: OutboxRelay;

beforeAll(async () => {
  f = await startMailFixture();
  relay = f.mdb.openRelay('mail');
}, 300_000);

afterAll(async () => {
  await f.close();
});

const CAL = [CAPABILITIES.core, CAPABILITIES.calendars];
const CARD = [CAPABILITIES.core, CAPABILITIES.contacts];

type Response = [string, Record<string, unknown>, string];
const first = (r: { methodResponses: unknown[] }) => r.methodResponses[0] as Response;

async function accountRows(userId: string) {
  const { rows } = await f.mdb.env.superuser.query<{
    tenant_id: string;
    account_name: string;
    stalwart_account_id: string;
    status: string;
  }>('select * from mail.accounts where user_id = $1', [userId]);
  return rows;
}

async function provisionedEvents() {
  const events = await relay.claim(500, 30);
  await relay.ack(events.map((e) => e.id));
  return events.filter((e) => e.type === ACCOUNT_PROVISIONED);
}

describe('mail accounts', () => {
  it('forces RLS on every table of the mail schema', async () => {
    await assertRlsCoverage(f.mdb.env.superuser, 'mail');
  });

  it('creates the Stalwart account and its row on first use, named after the user id', async () => {
    const ctx = f.user();
    const account = await f.mail.ensureAccount(ctx);
    expect(account.accountName).toBe(`${ctx.userId}@${f.stalwart.technicalDomain}`);
    expect(await accountRows(ctx.userId)).toEqual([
      expect.objectContaining({
        tenant_id: ctx.tenantId,
        account_name: account.accountName,
        stalwart_account_id: account.accountId,
        status: 'active',
      }),
    ]);
  });

  it('provisions once under concurrent first calls: one row, one event, one calendar, one address book', async () => {
    await provisionedEvents();
    const ctx = f.user();
    const results = await Promise.all(Array.from({ length: 5 }, () => f.mail.ensureAccount(ctx)));
    expect(new Set(results.map((r) => r.accountId)).size).toBe(1);
    expect(await accountRows(ctx.userId)).toHaveLength(1);
    const events = await provisionedEvents();
    expect(events.map((e) => [e.tenantId, e.payload])).toEqual([
      [ctx.tenantId, { userId: ctx.userId }],
    ]);
    // T15 : identifiants seulement.
    expect(Object.keys(events[0]?.payload ?? {})).toEqual(['userId']);
    const calendars = first(
      await f.mail.jmap(ctx, 'calendars', CAL, [['Calendar/get', { ids: null }, 'c']]),
    );
    expect(calendars[1].list).toHaveLength(1);
    const books = first(
      await f.mail.jmap(ctx, 'contacts', CARD, [['AddressBook/get', { ids: null }, 'b']]),
    );
    expect(books[1].list).toHaveLength(1);
  });

  it('refuses the user id of another tenant’s account', async () => {
    const ctx = f.user();
    await f.mail.ensureAccount(ctx);
    const other = { ...f.user(), userId: ctx.userId };
    await expect(f.mail.ensureAccount(other)).rejects.toThrow();
    expect(await accountRows(ctx.userId)).toHaveLength(1);
  });

  it('refuses every call of a disabled account', async () => {
    const ctx = f.user();
    await f.mail.ensureAccount(ctx);
    await f.mdb.env.superuser.query(
      "update mail.accounts set status = 'disabled' where user_id = $1",
      [ctx.userId],
    );
    await expect(f.mail.ensureAccount(ctx)).rejects.toBeInstanceOf(AccountDisabledError);
    await expect(
      f.mail.jmap(ctx, 'calendars', CAL, [['Calendar/get', { ids: null }, 'c']]),
    ).rejects.toBeInstanceOf(AccountDisabledError);
  });

  it('gives the DAV server and the technical user name (E6)', async () => {
    const ctx = f.user();
    expect(await f.mail.getDavSettings(ctx)).toEqual({
      server: DAV_URL,
      username: `${ctx.userId}@${f.stalwart.technicalDomain}`,
    });
  });
});

describe('mail jmap', () => {
  it('runs the calls of the user’s own account', async () => {
    const ctx = f.user();
    const result = await f.mail.jmap(ctx, 'calendars', CAL, [['Calendar/get', { ids: null }, 'c']]);
    expect(first(result)[0]).toBe('Calendar/get');
  });

  it('refuses a call that names Bob’s account, before sending it', async () => {
    const alice = f.user();
    const bob = f.user();
    const { accountId } = await f.mail.ensureAccount(bob);
    await f.mail.ensureAccount(alice);
    await expect(
      f.mail.jmap(alice, 'calendars', CAL, [['CalendarEvent/get', { accountId, ids: null }, 'e']]),
    ).rejects.toBeInstanceOf(ForbiddenCallError);
  });

  it('uploads a blob that CalendarEvent/parse reads', async () => {
    const ctx = f.user();
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//NewGate//test//FR',
      'BEGIN:VEVENT',
      'UID:upload-1@newgate.test',
      'DTSTAMP:20270101T000000Z',
      'DTSTART:20270105T090000Z',
      'DTEND:20270105T100000Z',
      'SUMMARY:Réunion',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const body = new Response(ics).body ?? new ReadableStream();
    const { blobId } = await f.mail.uploadBlob(ctx, 'calendars', body, 'text/calendar', 1024);
    const parsed = first(
      await f.mail.jmap(ctx, 'calendars', CAL, [
        ['CalendarEvent/parse', { blobIds: [blobId] }, 'p'],
      ]),
    );
    expect(JSON.stringify(parsed[1].parsed)).toContain('Réunion');
    const big = new Response('x'.repeat(2048)).body ?? new ReadableStream();
    await expect(
      f.mail.uploadBlob(ctx, 'calendars', big, 'text/calendar', 1024),
    ).rejects.toBeInstanceOf(BlobTooLargeError);
  });
});

describe('mail app passwords', () => {
  it('stops at 20 app passwords per account (maxAppPasswords, D-62)', async () => {
    const ctx = f.user();
    for (let i = 0; i < 20; i += 1) await f.mail.createAppPassword(ctx, `n${String(i)}`);
    await expect(f.mail.createAppPassword(ctx, 'n20')).rejects.toBeInstanceOf(
      AppPasswordLimitError,
    );
    expect(await f.mail.listAppPasswords(ctx)).toHaveLength(20);
  });

  it('answers NotFoundError for an unknown or malformed id', async () => {
    const ctx = f.user();
    await expect(f.mail.revokeAppPassword(ctx, 'zz')).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.mail.revokeAppPassword(ctx, '../x')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('place prise (D-119)', () => {
  it('measures once for reads close together, one person at a time on the shared account', async () => {
    let measuring = 0;
    let most = 0;
    let measures = 0;
    const mail = f.createMail((real) => ({
      ...real,
      async call(...args) {
        if (!JSON.stringify(args[2]).includes('usedDiskQuota')) return real.call(...args);
        measures += 1;
        most = Math.max(most, (measuring += 1));
        try {
          return await real.call(...args);
        } finally {
          measuring -= 1;
        }
      },
    }));
    const people = [f.user(), f.user(), f.user()];
    for (const ctx of people) await mail.ensureAccount(ctx);
    const read = await Promise.all([...people, ...people].map((ctx) => mail.getSpace(ctx)));
    for (const { usedBytes } of read) expect(usedBytes).toBeGreaterThan(0);
    for (const ctx of people) await mail.getSpace(ctx);
    expect(measures).toBe(3);
    expect(most).toBe(1);
  });

  it('refuses a suspended account, even just measured', async () => {
    const ctx = f.user();
    await f.mail.getSpace(ctx);
    await f.mail.suspendAccount(ctx);
    await expect(f.mail.getSpace(ctx)).rejects.toBeInstanceOf(AccountDisabledError);
  });
});
