// Routes de l'agenda de bout en bout (D-60, D-65) : problèmes RFC 9457, rejeu par uid, séries en
// lecture seule, et isolation : Bob (autre tenant) et Carol (même tenant) reçoivent 404 partout.
import { readFileSync } from 'node:fs';
import { parseTenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Groupware, startGroupware, type Who } from './groupware.ts';

let g: Groupware;
let alice: Who;
let bob: Who;
let carol: Who;

beforeAll(async () => {
  g = await startGroupware(['tenancy', 'identity', 'mail', 'calendar']);
  alice = g.person(g.tenants.acme, 'alice@acme.test');
  carol = g.person(g.tenants.acme, 'carol@acme.test');
  bob = g.person(g.tenants.globex, 'bob@globex.test');
}, 300_000);

afterAll(async () => {
  await g.close();
});

const meeting = (over: Record<string, unknown> = {}) => ({
  title: 'Réunion',
  start: '2027-03-28T10:00',
  end: '2027-03-28T11:00',
  allDay: false,
  timeZone: 'Europe/Paris',
  ...over,
});

/** Série hebdomadaire écrite directement dans Stalwart (comme par un téléphone). */
async function weeklySeries(who: Who, rule: Record<string, unknown> = {}): Promise<string> {
  const me = await g.call(who, 'GET', '/me');
  const userId = (me.json.user as { id: string }).id;
  const ctx = { tenantId: parseTenantId(who.tenant), userId };
  const mail = g.modules.mail;
  if (mail === undefined) throw new Error('mail absent');
  const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
  const cals = await mail.jmap(ctx, 'calendars', using, [['Calendar/get', { ids: null }, 'c']]);
  const calId = (cals.methodResponses[0] as [string, { list: { id: string }[] }])[1].list[0]?.id;
  const set = await mail.jmap(ctx, 'calendars', using, [
    [
      'CalendarEvent/set',
      {
        create: {
          s: {
            '@type': 'Event',
            title: 'Hebdo',
            start: '2027-01-04T09:00:00',
            timeZone: 'Europe/Paris',
            duration: 'PT30M',
            recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly', ...rule },
            calendarIds: { [calId ?? '']: true },
          },
        },
      },
      's',
    ],
  ]);
  return (set.methodResponses[0] as [string, { created: { s: { id: string } } }])[1].created.s.id;
}

describe('calendar routes', () => {
  it('lists the calendars and creates, reads, lists, moves and deletes an event', async () => {
    const cals = await g.call(alice, 'GET', '/calendar/calendars');
    expect(cals.status).toBe(200);
    expect(cals.json.items).toEqual([expect.objectContaining({ name: 'Agenda', isDefault: true })]);

    const created = await g.call(alice, 'POST', '/calendar/events', { json: meeting() });
    expect(created.status).toBe(201);
    const id = created.json.id as string;
    expect(created.json).toMatchObject({
      start: '2027-03-28T10:00:00',
      end: '2027-03-28T11:00:00',
    });

    const read = await g.call(alice, 'GET', `/calendar/events/${id}`);
    expect(read.json).toEqual(created.json);

    const list = await g.call(
      alice,
      'GET',
      '/calendar/occurrences?from=2027-03-28&to=2027-03-29&timeZone=America/New_York',
    );
    expect(list.status).toBe(200);
    expect(list.json).toEqual({
      items: [expect.objectContaining({ eventId: id, start: '2027-03-28T04:00:00' })],
      truncated: false,
    });

    const moved = await g.call(alice, 'PATCH', `/calendar/events/${id}`, {
      json: { start: '2027-03-28T14:00', end: '2027-03-28T15:00' },
    });
    expect(moved.status).toBe(200);
    expect(moved.json.start).toBe('2027-03-28T14:00:00');

    expect((await g.call(alice, 'DELETE', `/calendar/events/${id}`)).status).toBe(204);
    expect((await g.call(alice, 'GET', `/calendar/events/${id}`)).status).toBe(404);
  });

  it('answers 200 with the same event when a creation is replayed with its uid', async () => {
    const uid = `replay-${String(Date.now())}@newgate.test`;
    const first = await g.call(alice, 'POST', '/calendar/events', { json: meeting({ uid }) });
    const again = await g.call(alice, 'POST', '/calendar/events', { json: meeting({ uid }) });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.json.id).toBe(first.json.id);
  });

  it('explains refused times with RFC 9457 problems', async () => {
    const cases: [unknown, number, string][] = [
      [
        meeting({ start: '2027-03-28T02:30', end: '2027-03-28T03:30' }),
        422,
        'nonexistent-local-time',
      ],
      [meeting({ end: '2027-03-28T09:00' }), 422, 'end-before-start'],
      [meeting({ timeZone: 'Mars/Olympus' }), 422, 'invalid-time-zone'],
      [meeting({ allDay: true }), 400, 'validation-failed'],
      [meeting({ title: 'x'.repeat(501) }), 400, 'validation-failed'],
      [meeting({ alerts: [0.5] }), 400, 'validation-failed'],
      [
        meeting({ recurrence: { frequency: 'daily', count: 3, until: '2027-05-01' } }),
        400,
        'validation-failed',
      ],
      // Le début est un dimanche.
      [
        meeting({ recurrence: { frequency: 'weekly', weekdays: ['mo'], until: null } }),
        400,
        'bad-request',
      ],
    ];
    for (const [json, status, slug] of cases) {
      const res = await g.call(alice, 'POST', '/calendar/events', { json });
      expect([res.status, res.json.type], JSON.stringify(json)).toEqual([
        status,
        `/problems/${slug}`,
      ]);
    }
    for (const query of [
      'query=&timeZone=UTC',
      'query=a',
      `query=${'x'.repeat(201)}&timeZone=UTC`,
    ]) {
      const res = await g.call(alice, 'GET', `/calendar/events?${query}`);
      expect([res.status, res.json.type], query).toEqual([400, '/problems/validation-failed']);
    }
    const window = await g.call(
      alice,
      'GET',
      '/calendar/occurrences?from=2027-01-01&to=2027-03-05&timeZone=UTC',
    );
    expect([window.status, window.json.type]).toEqual([400, '/problems/invalid-window']);
  });

  it('changes a series as a whole, and only the text of one written elsewhere (D-103)', async () => {
    const simple = await weeklySeries(alice);
    const read = await g.call(alice, 'GET', `/calendar/events/${simple}`);
    expect(read.json).toMatchObject({
      recurring: true,
      fixedDates: false,
      recurrence: { frequency: 'weekly', until: null },
    });
    const moved = await g.call(alice, 'PATCH', `/calendar/events/${simple}`, {
      json: { start: '2027-01-04T10:00', end: '2027-01-04T10:30' },
    });
    expect([moved.status, moved.json.start]).toEqual([200, '2027-01-04T10:00:00']);
    expect((await g.call(alice, 'DELETE', `/calendar/events/${simple}`)).status).toBe(204);

    const rich = await weeklySeries(alice, { byMonth: ['1'] });
    const text = await g.call(alice, 'PATCH', `/calendar/events/${rich}`, { json: { title: 'x' } });
    expect([text.status, text.json.title, text.json.fixedDates]).toEqual([200, 'x', true]);
    for (const json of [
      { start: '2027-01-04T10:00', end: '2027-01-04T10:30' },
      { recurrence: null },
    ]) {
      const res = await g.call(alice, 'PATCH', `/calendar/events/${rich}`, { json });
      expect([res.status, res.json.type]).toEqual([409, '/problems/read-only-recurrence']);
    }
  });

  it('changes and deletes one date of a series, never that of someone else (D-134)', async () => {
    const series = await weeklySeries(alice);
    const dates = async () => {
      const res = await g.call(
        alice,
        'GET',
        '/calendar/occurrences?from=2027-01-01&to=2027-01-27&timeZone=Europe/Paris',
      );
      const items = res.json.items as { eventId: string; occurrenceId: string; start: string }[];
      return items.filter((o) => o.eventId === series);
    };
    const [first, second] = await dates();
    const path = `/calendar/events/${first?.occurrenceId ?? ''}`;
    for (const other of [bob, carol]) {
      expect((await g.call(other, 'GET', path)).status).toBe(404);
      expect((await g.call(other, 'PATCH', path, { json: { title: 'volé' } })).status).toBe(404);
      expect((await g.call(other, 'DELETE', path)).status).toBe(404);
    }
    const one = await g.call(alice, 'PATCH', path, { json: { title: 'Cette fois' } });
    expect([one.status, one.json.title, one.json.single]).toEqual([200, 'Cette fois', true]);
    const alerts = await g.call(alice, 'PATCH', path, { json: { alerts: [5] } });
    expect([alerts.status, alerts.json.type]).toEqual([409, '/problems/read-only-recurrence']);
    const before = (await dates()).length;
    const gone = `/calendar/events/${second?.occurrenceId ?? ''}`;
    expect((await g.call(alice, 'DELETE', gone)).status).toBe(204);
    expect((await g.call(alice, 'DELETE', gone)).status).toBe(404);
    expect(await dates()).toHaveLength(before - 1);

    const whole = `/calendar/events/${series}`;
    const daily = { recurrence: { frequency: 'daily', until: null } };
    const asked = await g.call(alice, 'PATCH', whole, { json: daily });
    expect([asked.status, asked.json.type]).toEqual([409, '/problems/changed-dates']);
    const reset = await g.call(alice, 'PATCH', whole, { json: { ...daily, resetDates: true } });
    expect(reset.status).toBe(200);
    expect((await g.call(alice, 'DELETE', whole)).status).toBe(204);
  });

  it('creates and changes calendars, refuses twins and unwritable names', async () => {
    const travail = { name: 'Travail', color: '#1f5fbf' };
    const made = await g.call(alice, 'POST', '/calendar/calendars', { json: travail });
    expect([made.status, made.json.name]).toEqual([201, 'Travail']);
    const twin = await g.call(alice, 'POST', '/calendar/calendars', { json: travail });
    expect([twin.status, twin.json.type]).toEqual([409, '/problems/duplicate-calendar']);
    for (const name of ['', 'a\u0000b', 'a\ud800', 'a\uffff', 'x'.repeat(81)]) {
      const res = await g.call(alice, 'POST', '/calendar/calendars', {
        json: { name, color: null },
      });
      expect(res.status, JSON.stringify(name)).toBe(400);
    }
    const id = made.json.id as string;
    for (const other of [bob, carol]) {
      const res = await g.call(other, 'PATCH', `/calendar/calendars/${id}`, {
        json: { name: 'volé' },
      });
      expect(res.status, other.email).toBe(404);
    }
    const list = await g.call(alice, 'GET', '/calendar/calendars');
    expect(JSON.stringify(list.json)).not.toContain('volé');
  });

  it('answers 404 to Bob and Carol on every route for an event of Alice', async () => {
    const created = await g.call(alice, 'POST', '/calendar/events', { json: meeting() });
    const id = created.json.id as string;
    for (const other of [bob, carol]) {
      for (const [method, json] of [
        ['GET', undefined],
        ['PATCH', { title: 'volé' }],
        ['DELETE', undefined],
      ] as const) {
        const res = await g.call(other, method, `/calendar/events/${id}`, json ? { json } : {});
        expect(res.status, `${other.email} ${method}`).toBe(404);
      }
      const list = await g.call(
        other,
        'GET',
        '/calendar/occurrences?from=2027-03-28&to=2027-03-29&timeZone=Europe/Paris',
      );
      expect(list.json.items).toEqual([]);
      const search = await g.call(
        other,
        'GET',
        '/calendar/events?query=reunion&timeZone=Europe/Paris',
      );
      expect([search.status, search.json]).toEqual([200, { items: [], truncated: false }]);
      const target = await g.call(other, 'POST', '/calendar/events', {
        json: meeting({ calendarId: 'zz' }),
      });
      expect(target.status).toBe(404);
    }
    expect((await g.call(alice, 'GET', `/calendar/events/${id}`)).json.title).toBe('Réunion');
    const own = await g.call(alice, 'GET', '/calendar/events?query=reunion&timeZone=UTC');
    expect(own.json.items).toContainEqual(expect.objectContaining({ eventId: id }));
  });

  it('refuses every route without a token and writes nothing of the event to the logs', async () => {
    for (const [method, url] of [
      ['GET', '/calendar/calendars'],
      ['GET', '/calendar/events?query=a&timeZone=UTC'],
      ['POST', '/calendar/calendars'],
      ['PATCH', '/calendar/calendars/b'],
      ['GET', '/calendar/calendars/b/export'],
      ['GET', '/calendar/occurrences?from=2027-01-01&to=2027-01-02&timeZone=UTC'],
      ['GET', '/calendar/events/b'],
      ['POST', '/calendar/events'],
      ['PATCH', '/calendar/events/b'],
      ['DELETE', '/calendar/events/b'],
    ] as const) {
      expect((await g.call(null, method, url)).status).toBe(401);
    }
    const secret = 'Rendez-vous confidentiel 7f3a';
    await g.call(alice, 'POST', '/calendar/events', { json: meeting({ title: secret }) });
    expect(g.logLines.join('\n')).not.toContain(secret);
  });
});

describe('calendar export route (D-117)', () => {
  it('gives a file to its owner only, and never the content of another account', async () => {
    const zoe = g.person(g.tenants.acme, 'zoe@acme.test');
    const made = await g.call(zoe, 'POST', '/calendar/calendars', {
      json: { name: 'Club', color: '#2e7d32' },
    });
    const calendarId = made.json.id as string;
    const secret = 'Match confidentiel 5c1e';
    await g.call(zoe, 'POST', '/calendar/events', {
      json: meeting({ title: secret, calendarId }),
    });
    const url = `/calendar/calendars/${calendarId}/export`;
    const res = await g.call(zoe, 'GET', url);
    expect(res.status).toBe(200);
    expect(res.headers).toMatchObject({
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'attachment; filename="agenda.ics"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect(res.body).toContain(`SUMMARY:${secret}`);
    for (const other of [bob, carol]) {
      const theirs = await g.call(other, 'GET', url);
      expect(theirs.status, other.email).toBe(404);
      expect(theirs.body).not.toContain(secret);
    }
    expect(g.logLines.join('\n')).not.toContain(secret);
  });

  it('allows 30 exports per hour and per user, then 429', async () => {
    const yann = g.person(g.tenants.globex, 'yann@globex.test');
    const list = await g.call(yann, 'GET', '/calendar/calendars');
    const [own] = list.json.items as { id: string }[];
    const url = `/calendar/calendars/${own?.id ?? ''}/export`;
    for (let i = 0; i < 30; i += 1) expect((await g.call(yann, 'GET', url)).status).toBe(200);
    expect((await g.call(yann, 'GET', url)).status).toBe(429);
  });
});

describe('calendar import route', () => {
  const ics = (events: string) =>
    `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//NewGate//test//FR\r\n${events}END:VCALENDAR\r\n`;
  const vevent = (uid: string) =>
    `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20270101T000000Z\r\nDTSTART:20270301T100000Z\r\nDTEND:20270301T110000Z\r\nSUMMARY:Importé\r\nEND:VEVENT\r\n`;

  async function send(who: Who, body: string | Buffer, type = 'text/calendar', query = '') {
    const res = await g.app.inject({
      method: 'POST',
      url: `/api/v1/calendar/imports${query}`,
      headers: { authorization: `Bearer ${await g.token(who)}`, 'content-type': type },
      payload: body,
    });
    const json = res.headers['content-type']?.toString().includes('json')
      ? (JSON.parse(res.body) as Record<string, unknown>)
      : {};
    return { status: res.statusCode, json };
  }

  it('imports a text/calendar body and reports created, skipped and failed', async () => {
    const dora = g.person(g.tenants.acme, 'dora@acme.test');
    const file = ics(vevent('route-1') + vevent('route-2'));
    expect(await send(dora, file)).toEqual({
      status: 200,
      json: { created: 2, skipped: 0, failed: [] },
    });
    expect((await send(dora, file)).json).toEqual({ created: 0, skipped: 2, failed: [] });
    expect((await send(dora, file, 'text/calendar', '?calendarId=zz')).status).toBe(404);
  });

  it('refuses what is too large, unreadable or of another type', async () => {
    const erin = g.person(g.tenants.acme, 'erin@acme.test');
    const tooBig = await send(erin, Buffer.alloc(10 * 2 ** 20 + 1, 'a'));
    expect(tooBig.status).toBe(413);
    const many = ics(Array.from({ length: 5001 }, (_, i) => vevent(`m${String(i)}`)).join(''));
    expect(await send(erin, many)).toMatchObject({
      status: 413,
      json: { type: '/problems/import-too-large' },
    });
    expect(await send(erin, 'not a calendar')).toMatchObject({
      status: 422,
      json: { type: '/problems/malformed-file' },
    });
    expect((await send(erin, Buffer.from('PK\u0003\u0004'), 'application/zip')).status).toBe(415);
  });

  it('allows 10 imports per hour and per user, then 429', async () => {
    const fred = g.person(g.tenants.globex, 'fred@globex.test');
    for (let i = 0; i < 10; i += 1) {
      expect((await send(fred, ics(vevent(`h${String(i)}`)))).status).toBe(200);
    }
    expect((await send(fred, ics(vevent('h10')))).status).toBe(429);
  });
});

describe('invitation routes (D-110)', () => {
  const invitation = readFileSync(
    new URL('../../../tools/compat/invitations/google-request.ics', import.meta.url),
    'utf8',
  );
  async function send(
    who: Who | null,
    route: string,
    body: string | Buffer,
    type = 'text/calendar',
  ) {
    const res = await g.app.inject({
      method: 'POST',
      url: `/api/v1/calendar/invitations/${route}`,
      headers: {
        ...(who === null ? {} : { authorization: `Bearer ${await g.token(who)}` }),
        'content-type': type,
      },
      payload: body,
    });
    return { status: res.statusCode, json: JSON.parse(res.body) as Record<string, unknown> };
  }
  const READ = 'read?timeZone=Europe%2FParis';

  it('reads without writing, then applies, for this account only', async () => {
    const [gina, hugo] = ['gina', 'hugo'].map((n) =>
      g.person(g.tenants.acme, `${n}@acme.test`),
    ) as [Who, Who];
    const first = await send(gina, READ, invitation);
    expect(first).toMatchObject({
      status: 200,
      json: { invitation: { title: 'Réunion de chantier', existing: null } },
    });
    const applied = await send(gina, 'apply', invitation);
    expect(applied.status).toBe(200);
    expect((await send(gina, READ, invitation)).json).toMatchObject({
      invitation: { existing: { eventId: applied.json.eventId, state: 'current' } },
    });
    expect((await send(hugo, READ, invitation)).json).toMatchObject({
      invitation: { existing: null },
    });
    const forged = invitation.replaceAll('paul@example.org', 'pirate@example.org');
    expect(await send(gina, 'apply?answer=declined', forged)).toMatchObject({
      status: 409,
      json: { type: '/problems/invitation-not-applicable' },
    });
  });

  it('allows 120 readings per minute and per user, then 429', async () => {
    const jean = g.person(g.tenants.acme, 'jean@acme.test');
    for (let i = 0; i < 120; i += 1) await send(jean, READ, 'bonjour');
    expect((await send(jean, READ, 'bonjour')).status).toBe(429);
  });

  it('refuses what is not an invitation, too large, of another type or unauthenticated', async () => {
    const ines = g.person(g.tenants.acme, 'ines@acme.test');
    expect(await send(ines, READ, 'bonjour')).toEqual({ status: 200, json: { invitation: null } });
    expect((await send(ines, 'apply', 'bonjour')).status).toBe(409);
    expect((await send(ines, READ, Buffer.alloc(2 ** 20 + 1, 'a'))).status).toBe(413);
    expect((await send(ines, READ, invitation, 'application/zip')).status).toBe(415);
    expect((await send(ines, 'read?timeZone=Mars', invitation)).status).toBe(422);
    expect((await send(ines, 'apply?answer=maybe', invitation)).status).toBe(400);
    expect((await send(ines, 'apply?calendarId=zz', invitation)).status).toBe(404);
    expect((await send(null, READ, invitation)).status).toBe(401);
  });
});
