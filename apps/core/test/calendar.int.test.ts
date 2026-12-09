// Routes de l'agenda de bout en bout (D-60, D-65) : problèmes RFC 9457, rejeu par uid, séries en
// lecture seule, et isolation : Bob (autre tenant) et Carol (même tenant) reçoivent 404 partout.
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
async function weeklySeries(who: Who): Promise<string> {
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
            recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly' },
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
    ];
    for (const [json, status, slug] of cases) {
      const res = await g.call(alice, 'POST', '/calendar/events', { json });
      expect([res.status, res.json.type], JSON.stringify(json)).toEqual([
        status,
        `/problems/${slug}`,
      ]);
    }
    const window = await g.call(
      alice,
      'GET',
      '/calendar/occurrences?from=2027-01-01&to=2027-03-05&timeZone=UTC',
    );
    expect([window.status, window.json.type]).toEqual([400, '/problems/invalid-window']);
  });

  it('keeps a series read-only: 409 read-only-recurrence', async () => {
    const id = await weeklySeries(alice);
    const read = await g.call(alice, 'GET', `/calendar/events/${id}`);
    expect(read.json.recurring).toBe(true);
    for (const [method, json] of [
      ['PATCH', { title: 'x' }],
      ['DELETE', undefined],
    ] as const) {
      const res = await g.call(alice, method, `/calendar/events/${id}`, json ? { json } : {});
      expect([res.status, res.json.type]).toEqual([409, '/problems/read-only-recurrence']);
    }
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
      const target = await g.call(other, 'POST', '/calendar/events', {
        json: meeting({ calendarId: 'zz' }),
      });
      expect(target.status).toBe(404);
    }
    expect((await g.call(alice, 'GET', `/calendar/events/${id}`)).json.title).toBe('Réunion');
  });

  it('refuses every route without a token and writes nothing of the event to the logs', async () => {
    for (const [method, url] of [
      ['GET', '/calendar/calendars'],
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
