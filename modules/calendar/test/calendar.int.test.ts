// Module calendar contre un vrai Stalwart (D-58, D-65, D-67) : fuseaux, corpus, récurrences,
// correctif minimal vérifié par CalDAV, isolation entre comptes.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  MAIL_MIGRATIONS_DIR,
  type MailApi,
  type MailContext,
  NotFoundError,
  type TokenIssuer,
} from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import {
  createTestIssuer,
  startStalwartTestServer,
  type StalwartTestServer,
  type TestIssuer,
} from '@newgate/testing';
import { exportJWK, generateKeyPair } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type CalendarApi,
  createCalendarModule,
  EndBeforeStartError,
  InvalidTimeZoneError,
  InvalidWindowError,
  NonexistentLocalTimeError,
  ReadOnlyRecurrenceError,
} from '../src/index.ts';

let mdb: ModuleTestDatabase;
let stalwart: StalwartTestServer;
let issuer: TestIssuer;
let tokens: TokenIssuer;
let mail: MailApi;
let calendar: CalendarApi;

const tenantA = parseTenantId(newId());
const user = (tenantId = tenantA): MailContext => ({ tenantId, userId: newId() });

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk = { ...(await exportJWK(privateKey)), kid: 'calendar-test' };
  issuer = await createTestIssuer({ privateKey: jwk });
  [mdb, stalwart] = await Promise.all([
    startModuleTestDatabase({ modules: [{ module: 'mail', migrationsDir: MAIL_MIGRATIONS_DIR }] }),
    startStalwartTestServer({ issuer }),
  ]);
  tokens = createTokenIssuer({
    issuerUrl: issuer.url,
    accountDomain: stalwart.technicalDomain,
    privateKey: jwk,
  });
  mail = createMailModule({
    db: mdb.open('mail'),
    tokens,
    jmap: createJmapClient({ baseUrl: stalwart.baseUrl }),
    accountDomain: stalwart.technicalDomain,
    davUrl: 'https://dav.example.test',
  });
  calendar = createCalendarModule({ mail });
});

afterAll(async () => {
  await Promise.all([mdb.close(), stalwart.stop()]);
  await issuer.stop();
});

const corpus = (file: string) =>
  readFileSync(new URL(`../../../tools/compat/calendar/${file}`, import.meta.url), 'utf8');

/** Import du corpus comme le fera la tâche 8 : blob, CalendarEvent/parse, puis /set. */
async function importIcs(ctx: MailContext, ics: string): Promise<void> {
  const bytes = new TextEncoder().encode(ics);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(bytes);
      c.close();
    },
  });
  const { blobId } = await mail.uploadBlob(ctx, 'calendars', body, 'text/calendar', 1_000_000);
  const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
  const parsed = await mail.jmap(ctx, 'calendars', using, [
    ['CalendarEvent/parse', { blobIds: [blobId] }, 'p'],
  ]);
  const events = (parsed.methodResponses[0] as [string, { parsed: Record<string, object[]> }])[1]
    .parsed[blobId];
  const [cal] = await calendar.listCalendars(ctx);
  const create = Object.fromEntries(
    (events ?? []).map((event, i) => {
      // `method` (METHOD:PUBLISH) est immuable pour /set (fait 5).
      const rest = Object.fromEntries(Object.entries(event).filter(([key]) => key !== 'method'));
      return [`i${String(i)}`, { ...rest, calendarIds: { [cal?.id ?? '']: true } }];
    }),
  );
  const set = await mail.jmap(ctx, 'calendars', using, [['CalendarEvent/set', { create }, 's']]);
  const result = (set.methodResponses[0] as [string, { notCreated?: unknown }])[1];
  expect(result.notCreated ?? null).toBeNull();
}

async function dav(ctx: MailContext, method: string, path: string, body?: string) {
  const { accountName } = await mail.ensureAccount(ctx);
  const response = await fetch(`${stalwart.baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await tokens.sign(accountName, ['calendars'])}`,
      'content-type': 'text/calendar; charset=utf-8',
    },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
}

const calPath = async (ctx: MailContext, name: string) =>
  `/dav/cal/${encodeURIComponent((await mail.ensureAccount(ctx)).accountName)}/default/${name}`;

const event = (over: Record<string, unknown> = {}) => ({
  title: 'Réunion',
  start: '2027-03-28T10:00',
  end: '2027-03-28T11:00',
  allDay: false,
  timeZone: 'Europe/Paris',
  ...over,
});

describe('calendar times', () => {
  it('lists the default calendar', async () => {
    expect(await calendar.listCalendars(user())).toEqual([
      { id: expect.any(String) as string, name: 'Agenda', color: null, isDefault: true },
    ]);
  });

  it('keeps 10:00–11:00 in Paris on 28 March 2027, read back and in the occurrences', async () => {
    const ctx = user();
    const { event: created, created: isNew } = await calendar.createEvent(ctx, event());
    expect(isNew).toBe(true);
    expect(created).toMatchObject({
      start: '2027-03-28T10:00:00',
      end: '2027-03-28T11:00:00',
      timeZone: 'Europe/Paris',
      allDay: false,
      recurring: false,
    });
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2027-03-28',
      to: '2027-03-29',
      timeZone: 'Europe/Paris',
    });
    expect(items).toEqual([
      expect.objectContaining({ eventId: created.id, start: '2027-03-28T10:00:00' }),
    ]);
  });

  it('shows 9:00 in New York on 16 March 2027 at 14:00 in Paris', async () => {
    const ctx = user();
    await calendar.createEvent(
      ctx,
      event({ start: '2027-03-16T09:00', end: '2027-03-16T10:00', timeZone: 'America/New_York' }),
    );
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2027-03-16',
      to: '2027-03-17',
      timeZone: 'Europe/Paris',
    });
    expect(items[0]).toMatchObject({ start: '2027-03-16T14:00:00', end: '2027-03-16T15:00:00' });
  });

  it('keeps the all-day event of 15 January 2027 on that day in Los Angeles and Auckland', async () => {
    const ctx = user();
    await calendar.createEvent(
      ctx,
      event({ start: '2027-01-15', end: '2027-01-16', allDay: true }),
    );
    for (const timeZone of ['America/Los_Angeles', 'Pacific/Auckland']) {
      const { items } = await calendar.listOccurrences(ctx, {
        from: '2027-01-15',
        to: '2027-01-16',
        timeZone,
      });
      expect(items, timeZone).toEqual([
        expect.objectContaining({ start: '2027-01-15', end: '2027-01-16', allDay: true }),
      ]);
      const dayAfter = await calendar.listOccurrences(ctx, {
        from: '2027-01-16',
        to: '2027-01-17',
        timeZone,
      });
      expect(dayAfter.items, timeZone).toEqual([]);
    }
  });

  it('refuses a missing local time, an end before the start, a bad zone or window', async () => {
    const ctx = user();
    await expect(
      calendar.createEvent(ctx, event({ start: '2027-03-28T02:30', end: '2027-03-28T03:30' })),
    ).rejects.toBeInstanceOf(NonexistentLocalTimeError);
    await expect(
      calendar.createEvent(ctx, event({ end: '2027-03-28T09:00' })),
    ).rejects.toBeInstanceOf(EndBeforeStartError);
    await expect(
      calendar.listOccurrences(ctx, { from: '2027-01-01', to: '2027-01-02', timeZone: 'Nowhere' }),
    ).rejects.toBeInstanceOf(InvalidTimeZoneError);
    await expect(
      calendar.listOccurrences(ctx, { from: '2027-01-01', to: '2027-03-05', timeZone: 'UTC' }),
    ).rejects.toBeInstanceOf(InvalidWindowError);
  });

  it('replays a creation with the same uid without a duplicate', async () => {
    const ctx = user();
    const uid = `${randomUUID()}@newgate.test`;
    const first = await calendar.createEvent(ctx, event({ uid }));
    const second = await calendar.createEvent(ctx, event({ uid, title: 'Autre' }));
    expect(second).toEqual({ event: first.event, created: false });
  });
});

describe('calendar edits', () => {
  it('changes the title of a corpus event and keeps VALARM, CATEGORIES and X- lines (D-58)', async () => {
    const ctx = user();
    // Événement Thunderbird du corpus, sans sa récurrence (les séries sont en lecture seule).
    const single = corpus('thunderbird.ics')
      .replace(/^RRULE:FREQ=DAILY.*\r?\n/m, '')
      .replace(/^EXDATE:.*\r?\n/m, '')
      .replace(/BEGIN:VEVENT(?:(?!BEGIN:VEVENT)[\s\S])*?RECURRENCE-ID[\s\S]*?END:VEVENT\r?\n/, '');
    const path = await calPath(ctx, 'single');
    expect((await dav(ctx, 'PUT', path, single)).status).toBe(201);
    const before = (await dav(ctx, 'GET', path)).text;
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2027-03-10',
      to: '2027-03-11',
      timeZone: 'America/New_York',
    });
    expect(items).toHaveLength(1);
    const updated = await calendar.updateEvent(ctx, items[0]?.eventId ?? '', {
      title: 'Appel modifié',
    });
    expect(updated.title).toBe('Appel modifié');
    const after = (await dav(ctx, 'GET', path)).text;
    expect(after).toContain('SUMMARY:Appel modifié');
    // Le VEVENT entier, hors titre et horodatages de modification. VTIMEZONE est régénéré par
    // Stalwart (fait 5) et `VALUE=DURATION`, valeur par défaut de TRIGGER (RFC 5545), est omis.
    // Stalwart ajoute `JSID:kN` dans chaque VALARM (clé JSCalendar de l'alerte) : un ajout, pas une perte.
    const kept = (ics: string) =>
      (/BEGIN:VEVENT[\s\S]*?END:VEVENT/.exec(ics.replace(/\r?\n /g, ''))?.[0] ?? '')
        .split(/\r?\n/)
        .map((l) => l.replace(/^TRIGGER;VALUE=DURATION:/, 'TRIGGER:'))
        .filter((l) => !/^(SUMMARY|DTSTAMP|LAST-MODIFIED|SEQUENCE|JSID)[:;]/.test(l))
        .sort();
    expect(kept(after)).toEqual(kept(before));
    expect(kept(before).filter((l) => l.startsWith('X-MOZ'))).toHaveLength(2);
  });

  it('moves and then deletes a single event', async () => {
    const ctx = user();
    const { event: created } = await calendar.createEvent(ctx, event());
    const moved = await calendar.updateEvent(ctx, created.id, {
      start: '2027-03-28T14:00',
      end: '2027-03-28T16:30',
      location: 'Salle 2',
    });
    expect(moved).toMatchObject({
      start: '2027-03-28T14:00:00',
      end: '2027-03-28T16:30:00',
      location: 'Salle 2',
    });
    await calendar.deleteEvent(ctx, created.id);
    await expect(calendar.getEvent(ctx, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('calendar recurrences', () => {
  it('shows a moved occurrence at its new time and skips an excluded one', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2027-01-04',
      to: '2027-01-26',
      timeZone: 'Europe/Paris',
    });
    const weekly = items.filter((o) => o.title.startsWith('Réunion'));
    expect(weekly.map((o) => o.start)).toEqual([
      '2027-01-04T09:00:00',
      '2027-01-11T10:00:00',
      '2027-01-25T09:00:00',
    ]);
    expect(new Set(weekly.map((o) => o.eventId)).size).toBe(1);
    expect(weekly.every((o) => o.recurring)).toBe(true);
  });

  it('keeps a series and its instances read-only (409 read-only-recurrence)', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2027-01-04',
      to: '2027-01-05',
      timeZone: 'Europe/Paris',
    });
    const [first] = items;
    if (first === undefined) throw new Error('aucune occurrence');
    expect((await calendar.getEvent(ctx, first.eventId)).recurring).toBe(true);
    for (const id of [first.eventId, first.occurrenceId]) {
      await expect(calendar.updateEvent(ctx, id, { title: 'x' })).rejects.toBeInstanceOf(
        ReadOnlyRecurrenceError,
      );
      await expect(calendar.deleteEvent(ctx, id)).rejects.toBeInstanceOf(ReadOnlyRecurrenceError);
    }
  });

  it('shows a yearly all-day birthday until 2030', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const { items } = await calendar.listOccurrences(ctx, {
      from: '2030-03-01',
      to: '2030-04-01',
      timeZone: 'Pacific/Auckland',
    });
    expect(items.filter((o) => o.allDay)).toEqual([
      expect.objectContaining({
        title: 'Anniversaire de Zoé',
        start: '2030-03-16',
        end: '2030-03-17',
      }),
    ]);
    // La réunion du lundi 9 h à Paris tombe le lundi à 21 h à Auckland, encore en 2030.
    expect(items.find((o) => !o.allDay)).toMatchObject({ start: '2030-03-04T21:00:00' });
  });
});

describe('calendar isolation', () => {
  it('answers NotFoundError to Bob (other tenant) and Carol (same tenant) for Alice’s event', async () => {
    const alice = user();
    const { event: created } = await calendar.createEvent(alice, event());
    for (const other of [user(parseTenantId(newId())), user()]) {
      await expect(calendar.getEvent(other, created.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(calendar.updateEvent(other, created.id, { title: 'x' })).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(calendar.deleteEvent(other, created.id)).rejects.toBeInstanceOf(NotFoundError);
      const { items } = await calendar.listOccurrences(other, {
        from: '2027-03-28',
        to: '2027-03-29',
        timeZone: 'Europe/Paris',
      });
      expect(items).toEqual([]);
    }
    expect((await calendar.getEvent(alice, created.id)).title).toBe('Réunion');
  });
});
