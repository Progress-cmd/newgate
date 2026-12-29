// Module calendar contre un vrai Stalwart (D-58, D-65, D-67) : fuseaux, corpus, récurrences,
// correctif minimal vérifié par CalDAV, isolation entre comptes.
import { randomUUID } from 'node:crypto';
import {
  DuplicateCalendarError,
  MailboxFullError,
  type MailContext,
  NotFoundError,
} from '@newgate/module-mail';
import { newId, parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ChangedDatesError,
  EndBeforeStartError,
  InvalidTimeZoneError,
  InvalidWindowError,
  MAX_FOUND,
  MAX_OCCURRENCES,
  NonexistentLocalTimeError,
  ReadOnlyRecurrenceError,
} from '../src/index.ts';
import {
  type CalendarFixture,
  corpus,
  FULL_TENANT,
  startCalendarFixture,
  streamOf,
} from './support.ts';

let f: CalendarFixture;
beforeAll(async () => {
  f = await startCalendarFixture();
});
afterAll(async () => {
  await f.close();
});
const user = (tenantId?: Parameters<CalendarFixture['user']>[0]) => f.user(tenantId);

/** Import du corpus comme le fera la tâche 8 : blob, CalendarEvent/parse, puis /set. */
async function importIcs(ctx: MailContext, ics: string): Promise<void> {
  const { blobId } = await f.mail.uploadBlob(
    ctx,
    'calendars',
    streamOf(ics),
    'text/calendar',
    1_000_000,
  );
  const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
  const parsed = await f.mail.jmap(ctx, 'calendars', using, [
    ['CalendarEvent/parse', { blobIds: [blobId] }, 'p'],
  ]);
  const events = (parsed.methodResponses[0] as [string, { parsed: Record<string, object[]> }])[1]
    .parsed[blobId];
  const [cal] = await f.calendar.listCalendars(ctx);
  const create = Object.fromEntries(
    (events ?? []).map((event, i) => {
      // `method` (METHOD:PUBLISH) est immuable pour /set (fait 5).
      const rest = Object.fromEntries(Object.entries(event).filter(([key]) => key !== 'method'));
      return [`i${String(i)}`, { ...rest, calendarIds: { [cal?.id ?? '']: true } }];
    }),
  );
  const set = await f.mail.jmap(ctx, 'calendars', using, [['CalendarEvent/set', { create }, 's']]);
  const result = (set.methodResponses[0] as [string, { notCreated?: unknown }])[1];
  expect(result.notCreated ?? null).toBeNull();
}

async function dav(ctx: MailContext, method: string, path: string, body?: string) {
  const { accountName } = await f.mail.ensureAccount(ctx);
  const response = await fetch(`${f.stalwart.baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await f.tokens.sign(accountName, ['calendars'])}`,
      'content-type': 'text/calendar; charset=utf-8',
    },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
}

const calPath = async (ctx: MailContext, name: string) =>
  `/dav/cal/${encodeURIComponent((await f.mail.ensureAccount(ctx)).accountName)}/default/${name}`;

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
    expect(await f.calendar.listCalendars(user())).toEqual([
      { id: expect.any(String) as string, name: 'Agenda', color: null, isDefault: true },
    ]);
  });

  it('keeps 10:00–11:00 in Paris on 28 March 2027, read back and in the occurrences', async () => {
    const ctx = user();
    const { event: created, created: isNew } = await f.calendar.createEvent(ctx, event());
    expect(isNew).toBe(true);
    expect(created).toMatchObject({
      start: '2027-03-28T10:00:00',
      end: '2027-03-28T11:00:00',
      timeZone: 'Europe/Paris',
      allDay: false,
      recurring: false,
    });
    const { items } = await f.calendar.listOccurrences(ctx, {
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
    await f.calendar.createEvent(
      ctx,
      event({ start: '2027-03-16T09:00', end: '2027-03-16T10:00', timeZone: 'America/New_York' }),
    );
    const { items } = await f.calendar.listOccurrences(ctx, {
      from: '2027-03-16',
      to: '2027-03-17',
      timeZone: 'Europe/Paris',
    });
    expect(items[0]).toMatchObject({ start: '2027-03-16T14:00:00', end: '2027-03-16T15:00:00' });
  });

  it('keeps the all-day event of 15 January 2027 on that day in Los Angeles and Auckland', async () => {
    const ctx = user();
    await f.calendar.createEvent(
      ctx,
      event({ start: '2027-01-15', end: '2027-01-16', allDay: true }),
    );
    for (const timeZone of ['America/Los_Angeles', 'Pacific/Auckland']) {
      const { items } = await f.calendar.listOccurrences(ctx, {
        from: '2027-01-15',
        to: '2027-01-16',
        timeZone,
      });
      expect(items, timeZone).toEqual([
        expect.objectContaining({ start: '2027-01-15', end: '2027-01-16', allDay: true }),
      ]);
      const dayAfter = await f.calendar.listOccurrences(ctx, {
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
      f.calendar.createEvent(ctx, event({ start: '2027-03-28T02:30', end: '2027-03-28T03:30' })),
    ).rejects.toBeInstanceOf(NonexistentLocalTimeError);
    await expect(
      f.calendar.createEvent(ctx, event({ end: '2027-03-28T09:00' })),
    ).rejects.toBeInstanceOf(EndBeforeStartError);
    await expect(
      f.calendar.listOccurrences(ctx, {
        from: '2027-01-01',
        to: '2027-01-02',
        timeZone: 'Nowhere',
      }),
    ).rejects.toBeInstanceOf(InvalidTimeZoneError);
    await expect(
      f.calendar.listOccurrences(ctx, { from: '2027-01-01', to: '2027-03-05', timeZone: 'UTC' }),
    ).rejects.toBeInstanceOf(InvalidWindowError);
  });

  it('replays a creation with the same uid without a duplicate', async () => {
    const ctx = user();
    const uid = `${randomUUID()}@newgate.test`;
    const first = await f.calendar.createEvent(ctx, event({ uid }));
    const second = await f.calendar.createEvent(ctx, event({ uid, title: 'Autre' }));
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
    const { items } = await f.calendar.listOccurrences(ctx, {
      from: '2027-03-10',
      to: '2027-03-11',
      timeZone: 'America/New_York',
    });
    expect(items).toHaveLength(1);
    const updated = await f.calendar.updateEvent(ctx, items[0]?.eventId ?? '', {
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
    const { event: created } = await f.calendar.createEvent(ctx, event());
    const moved = await f.calendar.updateEvent(ctx, created.id, {
      start: '2027-03-28T14:00',
      end: '2027-03-28T16:30',
      location: 'Salle 2',
    });
    expect(moved).toMatchObject({
      start: '2027-03-28T14:00:00',
      end: '2027-03-28T16:30:00',
      location: 'Salle 2',
    });
    await f.calendar.deleteEvent(ctx, created.id);
    await expect(f.calendar.getEvent(ctx, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('calendar recurrences', () => {
  it('shows a moved occurrence at its new time and skips an excluded one', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const { items } = await f.calendar.listOccurrences(ctx, {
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

  it('changes the hours of a series written elsewhere without losing its changed dates', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const window = { from: '2027-01-04', to: '2027-01-26', timeZone: 'Europe/Paris' };
    const meetings = async () =>
      (await f.calendar.listOccurrences(ctx, window)).items.filter((o) =>
        o.title.startsWith('Réunion'),
      );
    const id = (await meetings())[0]?.eventId ?? '';
    await f.calendar.updateEvent(ctx, id, { start: '2027-01-04T08:00', location: 'Salle 9' });
    // La date déplacée garde son heure, la date supprimée ne revient pas.
    expect((await meetings()).map((o) => o.start)).toEqual([
      '2027-01-04T08:00:00',
      '2027-01-11T10:00:00',
      '2027-01-25T08:00:00',
    ]);
    const daily = { recurrence: { frequency: 'daily', until: null } } as const;
    await expect(f.calendar.updateEvent(ctx, id, daily)).rejects.toBeInstanceOf(ChangedDatesError);
    await f.calendar.updateEvent(ctx, id, { ...daily, resetDates: true });
    expect(await meetings()).toHaveLength(22);
    await f.calendar.deleteEvent(ctx, id);
    expect(await meetings()).toEqual([]);
  });

  it('changes and deletes one date of a series, as other clients read it', async () => {
    const ctx = user();
    const lines = (over: string[]) => [
      'BEGIN:VEVENT',
      'UID:une-date@example.org',
      'DTSTAMP:20261229T000000Z',
      ...over,
      'BEGIN:VALARM',
      'ACTION:AUDIO',
      'TRIGGER:-PT15M',
      'END:VALARM',
      'END:VEVENT',
    ];
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//FR',
      ...lines([
        'DTSTART;TZID=Europe/Paris:20270106T090000',
        'DTEND;TZID=Europe/Paris:20270106T100000',
        // Le mercredi, en janvier et février : une règle que NewGate ne sait pas récrire.
        'RRULE:FREQ=WEEKLY;BYMONTH=1,2',
        'SUMMARY:Cours',
        'X-FOO:serie',
      ]),
      ...lines([
        'RECURRENCE-ID;TZID=Europe/Paris:20270113T090000',
        'DTSTART;TZID=Europe/Paris:20270114T110000',
        'DTEND;TZID=Europe/Paris:20270114T120000',
        'SUMMARY:Cours déplacé',
        'X-FOO:date',
      ]),
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const path = await calPath(ctx, 'une-date.ics');
    expect((await dav(ctx, 'PUT', path, ics)).status).toBe(201);
    const window = { from: '2027-01-04', to: '2027-02-01', timeZone: 'Europe/Paris' };
    const dates = async () => (await f.calendar.listOccurrences(ctx, window)).items;
    const [first, second, third, fourth] = await dates();
    if (!first || !second || !third || !fourth) throw new Error('occurrences absentes');

    expect(await f.calendar.getEvent(ctx, second.occurrenceId)).toMatchObject({
      single: true,
      title: 'Cours déplacé',
      fixedDates: false,
      start: '2027-01-14T11:00:00',
    });
    await f.calendar.updateEvent(ctx, second.occurrenceId, { title: 'Cours à distance' });
    const changed = await f.calendar.updateEvent(ctx, third.occurrenceId, {
      start: '2027-01-21T14:00',
      end: '2027-01-21T14:30',
      location: 'Salle Été',
      description: 'Apporter le livre',
    });
    expect(changed).toMatchObject({
      id: third.occurrenceId,
      start: '2027-01-21T14:00:00',
      end: '2027-01-21T14:30:00',
      location: 'Salle Été',
    });
    await f.calendar.deleteEvent(ctx, fourth.occurrenceId);
    await f.calendar.deleteEvent(ctx, first.occurrenceId);
    expect((await dates()).map((o) => [o.title, o.start])).toEqual([
      ['Cours à distance', '2027-01-14T11:00:00'],
      ['Cours', '2027-01-21T14:00:00'],
    ]);
    for (const action of [
      f.calendar.deleteEvent(ctx, fourth.occurrenceId),
      f.calendar.updateEvent(ctx, fourth.occurrenceId, { title: 'x' }),
    ]) {
      await expect(action).rejects.toBeInstanceOf(NotFoundError);
    }
    await expect(
      f.calendar.updateEvent(ctx, third.occurrenceId, { alerts: [5] }),
    ).rejects.toBeInstanceOf(ReadOnlyRecurrenceError);

    const { text } = await dav(ctx, 'GET', path);
    const parts = text.split('BEGIN:VEVENT').slice(1);
    const part = (start: string) => parts.find((p) => p.includes(start)) ?? 'absent';
    for (const gone of ['20270106T090000', '20270127T090000']) {
      expect(part('RRULE')).toMatch(new RegExp(`EXDATE;TZID=Europe/Paris:.*${gone}`));
    }
    expect(part('RRULE')).toContain('SUMMARY:Cours\r\n');
    expect(part('RECURRENCE-ID;TZID=Europe/Paris:20270113T090000')).toContain('X-FOO:date');
    const own = part('RECURRENCE-ID;TZID=Europe/Paris:20270120T090000');
    expect(own).toContain('DTSTART;TZID=Europe/Paris:20270121T140000');
    expect(own).toContain('Salle Été');
    expect(own).toContain('ACTION:AUDIO');
  });

  it('keeps a date added after the end, and the length of a moved one, when the series changes hours', async () => {
    const ctx = user();
    const vevent = (...own: string[]) => [
      'BEGIN:VEVENT',
      'UID:ajoutee@example.org',
      'DTSTAMP:20261229T000000Z',
      ...own,
      'END:VEVENT',
    ];
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//FR',
      ...vevent(
        'DTSTART:20270104T100000Z',
        'DURATION:PT1H',
        'RRULE:FREQ=WEEKLY;UNTIL=20270125T235959Z',
        'RDATE:20270210T100000Z',
        'SUMMARY:Cours',
      ),
      ...vevent(
        'RECURRENCE-ID:20270111T100000Z',
        'DTSTART:20270111T150000Z',
        'DURATION:PT1H',
        'SUMMARY:Cours',
      ),
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    expect((await dav(ctx, 'PUT', await calPath(ctx, 'ajoutee.ics'), ics)).status).toBe(201);
    const window = { from: '2027-01-04', to: '2027-02-20', timeZone: 'UTC' };
    const dates = async () => (await f.calendar.listOccurrences(ctx, window)).items;
    await f.calendar.updateEvent(ctx, (await dates())[0]?.eventId ?? '', {
      start: '2027-01-04T09:00',
      end: '2027-01-04T11:00',
    });
    expect((await dates()).map((o) => [o.start, o.end])).toEqual([
      ['2027-01-04T09:00:00', '2027-01-04T11:00:00'],
      ['2027-01-11T15:00:00', '2027-01-11T16:00:00'],
      ['2027-01-18T09:00:00', '2027-01-18T11:00:00'],
      ['2027-01-25T09:00:00', '2027-01-25T11:00:00'],
      ['2027-02-10T09:00:00', '2027-02-10T11:00:00'],
    ]);
  });

  it('keeps what it does not know of a changed date when the series changes hours', async () => {
    const ctx = user();
    const path = await calPath(ctx, 'inconnu.ics');
    const vevent = (...own: string[]) => [
      'BEGIN:VEVENT',
      'UID:inconnu@example.org',
      'DTSTAMP:20261229T000000Z',
      ...own,
      'END:VEVENT',
    ];
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Example//FR',
      ...vevent('DTSTART:20270106T090000Z', 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY', 'SUMMARY:Cours'),
      ...vevent(
        'RECURRENCE-ID:20270113T090000Z',
        'DTSTART:20270114T110000Z',
        'DURATION:PT1H',
        'SUMMARY:Cours déplacé',
        'X-FOO:date',
      ),
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    expect((await dav(ctx, 'PUT', path, ics)).status).toBe(201);
    const { items } = await f.calendar.listOccurrences(ctx, {
      from: '2027-01-04',
      to: '2027-01-12',
      timeZone: 'UTC',
    });
    await f.calendar.updateEvent(ctx, items[0]?.eventId ?? '', {
      start: '2027-01-06T08:00',
      end: '2027-01-06T09:00',
    });
    const { text } = await dav(ctx, 'GET', path);
    expect(text).toMatch(/RECURRENCE-ID[^\r\n]*20270113T080000/);
    expect(text).toContain('X-FOO:date');
  });

  it('repeats an event across the time change, its last day included, as other clients read it', async () => {
    const ctx = user();
    const { event: created } = await f.calendar.createEvent(
      ctx,
      event({
        start: '2027-03-21T10:00',
        end: '2027-03-21T11:00',
        recurrence: {
          frequency: 'weekly',
          interval: 1,
          weekdays: [],
          firstDay: 'mo',
          count: null,
          until: '2027-04-04',
        },
      }),
    );
    expect(created).toMatchObject({
      recurring: true,
      fixedDates: false,
      recurrence: { frequency: 'weekly', weekdays: ['su'], until: '2027-04-04' },
    });
    const starts = async () =>
      (
        await f.calendar.listOccurrences(ctx, {
          from: '2027-03-15',
          to: '2027-05-01',
          timeZone: 'Europe/Paris',
        })
      ).items.map((o) => o.start);
    expect(await starts()).toEqual([
      '2027-03-21T10:00:00',
      '2027-03-28T10:00:00',
      '2027-04-04T10:00:00',
    ]);
    await f.calendar.updateEvent(ctx, created.id, {
      start: '2027-03-22T09:00',
      end: '2027-03-22T09:30',
    });
    expect(await starts()).toEqual(['2027-03-22T09:00:00', '2027-03-29T09:00:00']);
    await f.calendar.updateEvent(ctx, created.id, { recurrence: null });
    expect(await starts()).toEqual(['2027-03-22T09:00:00']);
    expect((await f.calendar.getEvent(ctx, created.id)).recurring).toBe(false);
  });

  it('repeats a whole day until a date, written as a date for the other clients', async () => {
    const ctx = user();
    await f.calendar.createEvent(
      ctx,
      event({
        start: '2027-06-01',
        end: '2027-06-02',
        allDay: true,
        recurrence: {
          frequency: 'daily',
          interval: 1,
          weekdays: [],
          firstDay: 'mo',
          count: null,
          until: '2027-06-03',
        },
      }),
    );
    const { items } = await f.calendar.listOccurrences(ctx, {
      from: '2027-05-30',
      to: '2027-06-10',
      timeZone: 'America/Los_Angeles',
    });
    expect(items.map((o) => o.start)).toEqual(['2027-06-01', '2027-06-02', '2027-06-03']);
    const { text } = await dav(
      ctx,
      'REPORT',
      await calPath(ctx, ''),
      '<c:calendar-query xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:d="DAV:"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>',
    );
    expect(text).toMatch(/RRULE:FREQ=DAILY;UNTIL=20270603(?!T)/);
  });

  it('shows a yearly all-day birthday until 2030', async () => {
    const ctx = user();
    await importIcs(ctx, corpus('google.ics'));
    const { items } = await f.calendar.listOccurrences(ctx, {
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

describe('calendar reminders and richer series (D-133)', () => {
  it('writes reminders and rules that other clients read, and keeps the reminders of a phone', async () => {
    const ctx = user();
    const { event: created } = await f.calendar.createEvent(ctx, {
      ...event(),
      recurrence: {
        frequency: 'weekly',
        interval: 2,
        weekdays: ['su', 'we'],
        firstDay: 'mo',
        count: 5,
        until: null,
      },
      alerts: [10, 1440],
    });
    expect(created).toMatchObject({ alerts: [10, 1440], otherAlerts: 0, fixedDates: false });
    const { items } = await f.calendar.listOccurrences(ctx, {
      from: '2027-03-20',
      to: '2027-05-20',
      timeZone: 'Europe/Paris',
    });
    // Semaines du lundi : le dimanche 28 mars finit la sienne, la suivante commence le 5 avril.
    expect(items.map((o) => o.start.slice(0, 10))).toEqual([
      '2027-03-28',
      '2027-04-07',
      '2027-04-11',
      '2027-04-21',
      '2027-04-25',
    ]);
    const report = `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"/></c:filter></c:calendar-query>`;
    const read = async () => (await dav(ctx, 'REPORT', await calPath(ctx, ''), report)).text;
    const ics = await read();
    expect(ics).toMatch(/RRULE:(?=.*FREQ=WEEKLY)(?=.*INTERVAL=2)(?=.*COUNT=5)(?=.*BYDAY=WE,SU)/);
    expect(ics).toContain('TRIGGER:-PT10M');
    expect(ics).toContain('TRIGGER:-P1D');

    const path = await calPath(ctx, 'phone.ics');
    const alarm = (...lines: string[]) => ['BEGIN:VALARM', ...lines, 'END:VALARM'];
    const put = await dav(
      ctx,
      'PUT',
      path,
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//test//FR',
        'BEGIN:VEVENT',
        'UID:phone@test',
        'DTSTAMP:20270101T000000Z',
        'DTSTART:20270601T090000Z',
        'DTEND:20270601T100000Z',
        'SUMMARY:Téléphone',
        ...alarm('ACTION:DISPLAY', 'DESCRIPTION:Un', 'TRIGGER:-PT15M', 'X-TEST:gardé'),
        ...alarm('ACTION:DISPLAY', 'DESCRIPTION:Deux', 'TRIGGER;RELATED=END:-PT5M'),
        ...alarm('ACTION:AUDIO', 'TRIGGER:-PT30M'),
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
    expect(put.status).toBe(201);
    const [found] = (
      await f.calendar.searchEvents(ctx, { query: 'telephone', timeZone: 'Europe/Paris' })
    ).items;
    const id = found?.eventId ?? '';
    expect(await f.calendar.getEvent(ctx, id)).toMatchObject({ alerts: [15, 30], otherAlerts: 1 });
    const changed = await f.calendar.updateEvent(ctx, id, { alerts: [15, 60] });
    expect(changed).toMatchObject({ alerts: [15, 60], otherAlerts: 1 });
    const after = (await dav(ctx, 'GET', path)).text;
    expect(after).toContain('X-TEST:gardé');
    expect(after).toMatch(/TRIGGER;RELATED=END:-PT5M/);
    expect(after).toContain('TRIGGER:-PT1H');
    expect(after).not.toContain('ACTION:AUDIO');
  });
});

describe('calendar search (D-133)', () => {
  it('finds an event by part of a word, once per series, and only in one’s own calendar', async () => {
    const [ctx, other] = [user(), user()];
    await f.calendar.createEvent(ctx, {
      ...event({ title: 'Réunion d’équipe', location: 'Salle Été' }),
      recurrence: {
        frequency: 'daily',
        interval: 1,
        weekdays: [],
        firstDay: 'mo',
        count: null,
        until: null,
      },
    });
    await f.calendar.createEvent(ctx, event({ title: 'Dentiste', description: 'Réunir la carte' }));
    await f.calendar.createEvent(other, event({ title: 'Réunion secrète' }));
    const search = (query: string) =>
      f.calendar.searchEvents(ctx, { query, timeZone: 'America/New_York' });
    const { items, truncated } = await search('reuni');
    expect(truncated).toBe(false);
    expect(items.map((e) => e.title).sort()).toEqual(['Dentiste', 'Réunion d’équipe']);
    expect((await search('ete equipe')).items).toMatchObject([
      { start: '2027-03-28T04:00:00', location: 'Salle Été', recurring: true, past: false },
    ]);
    expect((await search('secrète')).items).toEqual([]);
    await expect(
      f.calendar.searchEvents(ctx, { query: 'x', timeZone: 'Mars/Base' }),
    ).rejects.toBeInstanceOf(InvalidTimeZoneError);
  });

  it('reads long descriptions in smaller parts instead of failing', async () => {
    const ctx = user();
    const [calendar] = await f.calendar.listCalendars(ctx);
    const description = 'é'.repeat(9_000);
    for (let batch = 0; batch < 4; batch += 1) {
      const create = Object.fromEntries(
        Array.from({ length: 100 }, (_, i) => [
          `e${String(i)}`,
          {
            '@type': 'Event',
            title: `Long ${String(batch * 100 + i)}`,
            start: '2027-01-05T09:00:00',
            duration: 'PT1H',
            timeZone: 'UTC',
            description,
            calendarIds: { [calendar?.id ?? '']: true },
          },
        ]),
      );
      await f.mail.jmap(
        ctx,
        'calendars',
        ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'],
        [['CalendarEvent/set', { create }, 's']],
      );
    }
    const { items } = await f.calendar.searchEvents(ctx, { query: 'long', timeZone: 'UTC' });
    expect(items).toHaveLength(MAX_FOUND);
    expect(
      (await f.calendar.searchEvents(ctx, { query: 'long 399', timeZone: 'UTC' })).items,
    ).toHaveLength(1);
  });
});

describe('calendars', () => {
  it('creates, renames and colours a calendar, for its owner only', async () => {
    const alice = user();
    const created = await f.calendar.createCalendar(alice, { name: 'Travail', color: '#1f5fbf' });
    expect(created).toMatchObject({ name: 'Travail', color: '#1f5fbf', isDefault: false });
    expect(await f.calendar.updateCalendar(alice, created.id, { name: 'Bureau' })).toMatchObject({
      name: 'Bureau',
      color: '#1f5fbf',
    });
    expect(await f.calendar.listCalendars(alice)).toHaveLength(2);
    const { event: inIt } = await f.calendar.createEvent(alice, event({ calendarId: created.id }));
    expect(inIt.calendarId).toBe(created.id);
    for (const other of [user(parseTenantId(newId())), user()]) {
      // Même identifiant chez l'autre compte : on ne touche jamais qu'à ses propres agendas.
      await f.calendar.updateCalendar(other, created.id, { name: 'x' }).catch((error: unknown) => {
        expect(error).toBeInstanceOf(NotFoundError);
      });
    }
    await expect(
      f.calendar.createCalendar(alice, { name: 'Bureau', color: '#1F5FBF' }),
    ).rejects.toThrow(DuplicateCalendarError);
    // Le nom le plus long de l'API, en caractères de trois octets.
    const long = '漢'.repeat(80);
    expect(await f.calendar.updateCalendar(alice, created.id, { name: long })).toMatchObject({
      name: long,
    });
    // Ce que l'échappement doit rendre tel quel, puis la couleur retirée.
    const odd = `R&D <1> "é" 'x' &amp; 👩‍💻`;
    expect(await f.calendar.updateCalendar(alice, created.id, { name: odd })).toMatchObject({
      id: created.id,
      name: odd,
    });
    expect(
      await f.calendar.updateCalendar(alice, created.id, { name: 'Bureau', color: null }),
    ).toMatchObject({ id: created.id, name: 'Bureau', color: null });
    expect((await f.calendar.listCalendars(alice)).map((c) => c.name).sort()).toEqual([
      'Agenda',
      'Bureau',
    ]);
  });
});

describe('calendar abuse', () => {
  it('bounds an endless FREQ=SECONDLY series over 62 days, in less than 5 s (T13)', async () => {
    const ctx = user();
    await importIcs(
      ctx,
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//NewGate//T13//FR',
        'BEGIN:VEVENT',
        'UID:t13-secondly@newgate.test',
        'DTSTAMP:20270101T000000Z',
        'DTSTART:20270501T000000Z',
        'DURATION:PT1S',
        'RRULE:FREQ=SECONDLY',
        'SUMMARY:Chaque seconde',
        'END:VEVENT',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
    );
    const started = performance.now();
    const { items, truncated } = await f.calendar.listOccurrences(ctx, {
      from: '2027-05-01T00:00:00',
      to: '2027-07-01T00:00:00',
      timeZone: 'Europe/Paris',
    });
    expect(performance.now() - started).toBeLessThan(5000);
    expect(items.length).toBeLessThanOrEqual(MAX_OCCURRENCES);
    // Stalwart coupe lui-même l'expansion (9 occurrences relevées le 2026-12-09) : la réponse
    // reste bornée, sans que core ait à tronquer.
    expect(items.length).toBeGreaterThan(0);
    expect(truncated).toBe(items.length >= MAX_OCCURRENCES);
  });
});

describe('calendar isolation', () => {
  it('answers NotFoundError to Bob (other tenant) and Carol (same tenant) for Alice’s event', async () => {
    const alice = user();
    const { event: created } = await f.calendar.createEvent(alice, event());
    for (const other of [user(parseTenantId(newId())), user()]) {
      await expect(f.calendar.getEvent(other, created.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        f.calendar.updateEvent(other, created.id, { title: 'x' }),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(f.calendar.deleteEvent(other, created.id)).rejects.toBeInstanceOf(NotFoundError);
      const { items } = await f.calendar.listOccurrences(other, {
        from: '2027-03-28',
        to: '2027-03-29',
        timeZone: 'Europe/Paris',
      });
      expect(items).toEqual([]);
    }
    expect((await f.calendar.getEvent(alice, created.id)).title).toBe('Réunion');
  });

  it('exports a whole calendar that another account can import without loss', async () => {
    const alice = user();
    const files = ['google.ics', 'outlook.ics', 'thunderbird.ics', 'apple.ics'].map(corpus);
    for (const ics of files) await f.calendar.importIcs(alice, new TextEncoder().encode(ics));
    const [agenda] = await f.calendar.listCalendars(alice);
    const other = await f.calendar.createCalendar(alice, { name: 'Autre', color: null });
    await f.calendar.createEvent(alice, event({ calendarId: other.id, title: 'Ailleurs' }));

    const ics = await f.calendar.exportIcs(alice, agenda?.id ?? '');
    expect(ics).toContain('X-WR-CALNAME:Agenda\r\n');
    expect(ics).not.toContain('Ailleurs');
    const zones = [...ics.matchAll(/^TZID:(.+)\r$/gm)].map((m) => m[1]);
    expect(new Set(zones).size).toBe(zones.length);

    const bob = user();
    const back = await f.calendar.importIcs(bob, new TextEncoder().encode(ics));
    expect(back).toMatchObject({ skipped: 0, failed: [] });
    // Chaque objet revient identique, rappels, dates particulières et propriétés inconnues compris.
    const objects = async (ctx: MailContext) => {
      const [first] = await f.calendar.listCalendars(ctx);
      if (first === undefined) throw new Error('agenda absent');
      const all = await f.mail.readCalendar(ctx, first);
      return all
        .map((o) =>
          o
            .split(/\r?\n/)
            // Posés par le serveur à chaque écriture.
            .filter((line) => !/^(DTSTAMP|CREATED|LAST-MODIFIED|SEQUENCE)[:;]/.test(line))
            .sort()
            .join('\n'),
        )
        .sort();
    };
    expect(await objects(bob)).toEqual(await objects(alice));
    await expect(f.calendar.exportIcs(bob, 'zz')).rejects.toThrow(NotFoundError);
  });
});

describe('boîte pleine (D-120)', () => {
  it('says so instead of « unavailable », and still lets things go', async () => {
    const ctx = f.user(FULL_TENANT);
    await expect(f.calendar.createEvent(ctx, event())).rejects.toBeInstanceOf(MailboxFullError);
    const file = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//FR\r\nBEGIN:VEVENT\r\nUID:plein\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270301T100000Z\r\nSUMMARY:Plein\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
    expect(await f.calendar.importIcs(ctx, new TextEncoder().encode(file))).toEqual({
      created: 0,
      skipped: 0,
      failed: [{ uid: 'plein', reason: 'overQuota' }],
    });
  });
});
