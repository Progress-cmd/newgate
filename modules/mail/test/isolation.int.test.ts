// Isolation entre comptes Stalwart (D-59, D-67 ; T1 à T6 de docs/securite/agenda-contacts.md).
// Alice (tenant A) est la cible ; Bob (tenant B) et Carol (tenant A) l'attaquent avec leurs propres
// jetons dérivés, envoyés directement à Stalwart : la garde de mail (guardCalls) est contournée
// exprès, pour éprouver la seconde barrière, celle de Stalwart. Bloquant pour la fusion.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CAPABILITIES, type MailContext, type MailScope } from '../src/index.ts';
import { type MailFixture, startMailFixture } from './support.ts';

let f: MailFixture;

interface Person {
  ctx: MailContext;
  name: string;
  accountName: string;
  accountId: string;
}

let alice: Person;
let bob: Person;
let carol: Person;

const PRINCIPALS = 'urn:ietf:params:jmap:principals';
const WINDOW = { utcStart: '2027-03-01T00:00:00Z', utcEnd: '2027-03-08T00:00:00Z' };
const ALICE_SECRET = `alice-secret-${randomUUID()}`;

async function person(name: string, ctx: MailContext): Promise<Person> {
  const { accountName, accountId } = await f.mail.ensureAccount(ctx);
  return { ctx, name, accountName, accountId };
}

const bearer = async (p: Person, scope: MailScope = 'calendars') =>
  `Bearer ${await f.tokens.sign(p.accountName, [scope])}`;

/** JMAP brut vers Stalwart, sans la garde de mail. */
async function rawJmap(p: Person, scope: MailScope, using: string[], calls: unknown[]) {
  const response = await fetch(`${f.stalwart.baseUrl}/jmap/`, {
    method: 'POST',
    headers: { authorization: await bearer(p, scope), 'content-type': 'application/json' },
    body: JSON.stringify({ using, methodCalls: calls }),
  });
  return { status: response.status, text: await response.text() };
}

async function dav(
  p: Person,
  method: string,
  path: string,
  body?: string,
  headers: Record<string, string> = {},
  scope: MailScope = 'calendars',
) {
  const response = await fetch(new URL(path, f.stalwart.baseUrl), {
    method,
    headers: { authorization: await bearer(p, scope), ...headers },
    ...(body === undefined ? {} : { body }),
  });
  return { status: response.status, text: await response.text() };
}

const calPath = (p: Person, rest = '') =>
  `/dav/cal/${encodeURIComponent(p.accountName)}/default/${rest}`;
const palPath = (p: Person) => `/dav/pal/${encodeURIComponent(p.accountName)}/`;

const vevent = (uid: string, summary: string, extra: string[] = []) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//NewGate//isolation//FR',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20270101T000000Z',
    'DTSTART:20270302T090000Z',
    'DTEND:20270302T100000Z',
    `SUMMARY:${summary}`,
    ...extra,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

/** UID des événements du compte, lus par son propriétaire. */
async function uidsOf(p: Person): Promise<string[]> {
  const result = await f.mail.jmap(
    p.ctx,
    'calendars',
    [CAPABILITIES.core, CAPABILITIES.calendars],
    [
      ['CalendarEvent/query', {}, 'q'],
      [
        'CalendarEvent/get',
        {
          '#ids': { resultOf: 'q', name: 'CalendarEvent/query', path: '/ids' },
          properties: ['uid'],
        },
        'g',
      ],
    ],
  );
  const get = result.methodResponses[1] as [string, { list?: { uid: string }[] }, string];
  return (get[1].list ?? []).map((e) => e.uid);
}

async function createEvent(p: Person, uid: string, title: string) {
  const result = await f.mail.jmap(
    p.ctx,
    'calendars',
    [CAPABILITIES.core, CAPABILITIES.calendars],
    [
      [
        'CalendarEvent/set',
        {
          create: {
            e: {
              '@type': 'Event',
              uid,
              title,
              start: '2027-03-02T09:00:00',
              timeZone: 'Etc/UTC',
              duration: 'PT1H',
              calendarIds: { [await defaultCalendarId(p)]: true },
            },
          },
        },
        's',
      ],
    ],
  );
  return result.methodResponses[0] as [string, Record<string, unknown>, string];
}

async function defaultCalendarId(p: Person): Promise<string> {
  const result = await f.mail.jmap(
    p.ctx,
    'calendars',
    [CAPABILITIES.core, CAPABILITIES.calendars],
    [['Calendar/get', { ids: null }, 'c']],
  );
  const get = result.methodResponses[0] as [string, { list: { id: string }[] }, string];
  const id = get[1].list[0]?.id;
  if (id === undefined) throw new Error('no calendar');
  return id;
}

beforeAll(async () => {
  f = await startMailFixture();
  const a = f.user();
  alice = await person('alice', a);
  bob = await person('bob', f.user());
  carol = await person('carol', f.user(a.tenantId));
  expect(carol.ctx.tenantId).toBe(alice.ctx.tenantId);
  // Alice a un événement dans la fenêtre, que personne d'autre ne doit voir.
  const created = await createEvent(alice, `alice-${randomUUID()}`, ALICE_SECRET);
  expect(created[1].created).toBeDefined();
}, 300_000);

afterAll(async () => {
  await f.close();
});

describe.each([
  ['bob (other tenant)', () => bob],
  ['carol (same tenant)', () => carol],
])('%s cannot discover or reach alice', (_label, attacker) => {
  it('T1: gets no free/busy of alice, by JMAP or CalDAV', async () => {
    const eve = attacker();
    for (const id of [alice.accountName, alice.accountId]) {
      const result = await rawJmap(
        eve,
        'calendars',
        [CAPABILITIES.core, CAPABILITIES.calendars, PRINCIPALS],
        [['Principal/getAvailability', { accountId: eve.accountId, id, ...WINDOW }, 'a']],
      );
      expect(result.text).not.toMatch(/busyPeriods|2027-03-02/);
      expect(result.text).not.toContain(ALICE_SECRET);
    }
    const report = await dav(
      eve,
      'REPORT',
      calPath(alice),
      `<?xml version="1.0" encoding="utf-8"?>
<C:free-busy-query xmlns:C="urn:ietf:params:xml:ns:caldav">
  <C:time-range start="20270301T000000Z" end="20270308T000000Z"/>
</C:free-busy-query>`,
      { 'content-type': 'application/xml', depth: '1' },
    );
    expect([403, 404]).toContain(report.status);
    expect(report.text).not.toMatch(/FREEBUSY[:;]/);
    const outbox = await dav(
      eve,
      'POST',
      `/dav/cal/${encodeURIComponent(eve.accountName)}/`,
      [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//NewGate//isolation//FR',
        'METHOD:REQUEST',
        'BEGIN:VFREEBUSY',
        `UID:${randomUUID()}`,
        'DTSTAMP:20270101T000000Z',
        'DTSTART:20270301T000000Z',
        'DTEND:20270308T000000Z',
        `ORGANIZER:mailto:${eve.accountName}`,
        `ATTENDEE:mailto:${alice.accountName}`,
        'END:VFREEBUSY',
        'END:VCALENDAR',
        '',
      ].join('\r\n'),
      { 'content-type': 'text/calendar' },
    );
    expect(outbox.text).not.toMatch(/FREEBUSY[:;]/);
    expect(outbox.text).not.toContain(ALICE_SECRET);
  });

  it('T3: reads no collection of alice, and cannot share its own with her', async () => {
    const eve = attacker();
    for (const [path, scope] of [
      [calPath(alice), 'calendars'],
      [`/dav/card/${encodeURIComponent(alice.accountName)}/default/`, 'contacts'],
    ] as const) {
      const { status, text } = await dav(
        eve,
        'PROPFIND',
        path,
        '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>',
        { depth: '1', 'content-type': 'application/xml' },
        scope,
      );
      expect([403, 404], path).toContain(status);
      expect(text).not.toContain(ALICE_SECRET);
    }
    const acl = await dav(
      eve,
      'ACL',
      calPath(eve),
      `<?xml version="1.0" encoding="utf-8"?>
<D:acl xmlns:D="DAV:"><D:ace><D:principal><D:href>${palPath(alice)}</D:href></D:principal>
<D:grant><D:privilege><D:read/></D:privilege></D:grant></D:ace></D:acl>`,
      { 'content-type': 'application/xml' },
    );
    expect(acl.status).toBe(403);
    const calendarId = await defaultCalendarId(eve);
    const share = await rawJmap(
      eve,
      'calendars',
      [CAPABILITIES.core, CAPABILITIES.calendars],
      [
        [
          'Calendar/set',
          {
            accountId: eve.accountId,
            update: { [calendarId]: { shareWith: { [alice.accountId]: { mayReadItems: true } } } },
          },
          's',
        ],
      ],
    );
    expect(share.text).not.toMatch(/"updated":\{"/);
  });

  it('T4: cannot COPY or MOVE a resource into alice’s calendar', async () => {
    const eve = attacker();
    const name = `${randomUUID()}.ics`;
    const put = await dav(eve, 'PUT', calPath(eve, name), vevent(randomUUID(), 'intrus'), {
      'content-type': 'text/calendar',
    });
    expect([201, 204]).toContain(put.status);
    for (const method of ['COPY', 'MOVE']) {
      const target = `${f.stalwart.baseUrl}${calPath(alice, `${method}-${name}`)}`;
      const { status } = await dav(eve, method, calPath(eve, name), undefined, {
        destination: target,
        overwrite: 'T',
      });
      expect([403, 404, 502], method).toContain(status);
    }
    expect(await uidsOf(alice)).toHaveLength(1);
  });

  it('T6: finds no principal of alice by property search or principal-match', async () => {
    const eve = attacker();
    const searches = [
      `<?xml version="1.0" encoding="utf-8"?>
<D:principal-property-search xmlns:D="DAV:"><D:property-search><D:prop><D:displayname/></D:prop>
<D:match>${alice.ctx.userId.slice(0, 8)}</D:match></D:property-search>
<D:prop><D:displayname/></D:prop></D:principal-property-search>`,
      `<?xml version="1.0" encoding="utf-8"?>
<D:principal-property-search xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
<D:property-search><D:prop><C:calendar-user-address-set/></D:prop>
<D:match>${alice.accountName}</D:match></D:property-search>
<D:prop><D:displayname/></D:prop></D:principal-property-search>`,
      `<?xml version="1.0" encoding="utf-8"?>
<D:principal-match xmlns:D="DAV:"><D:self/><D:prop><D:displayname/></D:prop></D:principal-match>`,
    ];
    for (const body of searches) {
      const { text } = await dav(eve, 'REPORT', '/dav/pal/', body, {
        'content-type': 'application/xml',
        depth: '0',
      });
      expect(text).not.toContain(alice.ctx.userId);
    }
    const query = await rawJmap(
      eve,
      'calendars',
      [CAPABILITIES.core, PRINCIPALS],
      [['Principal/query', { accountId: eve.accountId, filter: {} }, 'q']],
    );
    const [response] = (
      JSON.parse(query.text) as { methodResponses: [string, { ids?: string[] }][] }
    ).methodResponses;
    expect(response?.[0]).toBe('error');
    expect(response?.[1].ids ?? []).not.toContain(alice.accountId);
  });
});

describe('invitations and UIDs across accounts', () => {
  it('T2: an event of alice naming bob and carol reaches none of their calendars', async () => {
    const uid = `invite-${randomUUID()}`;
    const participants = Object.fromEntries(
      [alice, bob, carol].map((p, i) => [
        `p${String(i)}`,
        {
          '@type': 'Participant',
          sendTo: { imip: `mailto:${p.accountName}` },
          roles: i === 0 ? { owner: true, attendee: true } : { attendee: true },
        },
      ]),
    );
    const jmap = await rawJmap(
      alice,
      'calendars',
      [CAPABILITIES.core, CAPABILITIES.calendars],
      [
        [
          'CalendarEvent/set',
          {
            accountId: alice.accountId,
            sendSchedulingMessages: true,
            create: {
              e: {
                '@type': 'Event',
                uid,
                title: 'Invitation',
                start: '2027-03-03T09:00:00',
                timeZone: 'Etc/UTC',
                duration: 'PT1H',
                calendarIds: { [await defaultCalendarId(alice)]: true },
                participants,
              },
            },
          },
          's',
        ],
      ],
    );
    expect(jmap.status).toBe(200);
    const davUid = `invite-dav-${randomUUID()}`;
    const put = await dav(
      alice,
      'PUT',
      calPath(alice, `${davUid}.ics`),
      vevent(davUid, 'Invitation DAV', [
        `ORGANIZER:mailto:${alice.accountName}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${bob.accountName}`,
        `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${carol.accountName}`,
      ]),
      { 'content-type': 'text/calendar' },
    );
    expect([201, 204]).toContain(put.status);
    for (const other of [bob, carol]) {
      const uids = await uidsOf(other);
      expect(uids, other.name).not.toContain(uid);
      expect(uids, other.name).not.toContain(davUid);
    }
  });

  it('T5: the same UID can live in two accounts', async () => {
    const uid = `shared-uid-${randomUUID()}`;
    expect((await createEvent(bob, uid, 'Bob'))[1].created).toBeDefined();
    expect((await createEvent(alice, uid, 'Alice'))[1].created).toBeDefined();
  });
});
