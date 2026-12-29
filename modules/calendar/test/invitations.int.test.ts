// Invitations contre un vrai Stalwart (D-110) : ce que dit la carte, et ce qui entre dans l'agenda.
import { readFileSync } from 'node:fs';
import { MailboxFullError, type MailContext } from '@newgate/module-mail';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InvitationNotApplicableError } from '../src/index.ts';
import {
  type CalendarFixture,
  corpus as icsCorpus,
  FULL_TENANT,
  startCalendarFixture,
} from './support.ts';

let f: CalendarFixture;
beforeAll(async () => {
  f = await startCalendarFixture({ identities: ['contact@un.test', 'alice@un.test'] });
});
afterAll(async () => {
  await f.close();
});

const corpus = (name = 'google') =>
  readFileSync(
    new URL(`../../../tools/compat/invitations/${name}-request.ics`, import.meta.url),
    'utf8',
  );
const PARIS = 'Europe/Paris';
const read = (ctx: MailContext, ics: string, timeZone = PARIS) =>
  f.calendar.readInvitation(ctx, new TextEncoder().encode(ics), timeZone);
const apply = (
  ctx: MailContext,
  ics: string,
  answer: 'accepted' | 'tentative' | 'declined' | null = 'accepted',
  calendarId?: string,
) => f.calendar.applyInvitation(ctx, new TextEncoder().encode(ics), { answer, calendarId });
const january = async (ctx: MailContext) =>
  (await f.calendar.listOccurrences(ctx, { from: '2027-01-01', to: '2027-02-01', timeZone: PARIS }))
    .items;
/** La même invitation, à sa version suivante. */
const next = (ics: string, changes: [string, string][] = []) =>
  [['SEQUENCE:0', 'SEQUENCE:1'] as [string, string], ...changes].reduce(
    (text, [from, to]) => text.replace(from, to),
    ics,
  );
const cancel = (ics: string) =>
  ics.replace('METHOD:REQUEST', 'METHOD:CANCEL').replace('STATUS:CONFIRMED', 'STATUS:CANCELLED');

/** Événement tel que Stalwart le garde. */
async function stored(ctx: MailContext, id: string) {
  const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
  const { methodResponses } = await f.mail.jmap(ctx, 'calendars', using, [
    ['CalendarEvent/get', { ids: [id] }, 'g'],
  ]);
  const [event] = (methodResponses[0] as [string, { list: Record<string, unknown>[] }])[1].list;
  return event as Record<string, unknown> & {
    participants: Record<string, { calendarAddress: string; participationStatus?: string }>;
  };
}

describe('readInvitation', () => {
  it('shows a Google invitation in the time zone of the reader', async () => {
    const ctx = f.user();
    expect(await read(ctx, corpus())).toEqual({
      method: 'request',
      title: 'Réunion de chantier',
      start: '2027-01-12T14:00:00',
      end: '2027-01-12T15:00:00',
      allDay: false,
      location: 'Mairie, salle 2',
      recurring: false,
      recurrence: null,
      single: false,
      mine: false,
      organizer: 'paul@example.org',
      invitedAs: 'alice@un.test',
      guest: null,
      existing: null,
      conflict: null,
    });
    expect(await read(ctx, corpus(), 'America/New_York')).toMatchObject({
      start: '2027-01-12T08:00:00',
    });
    expect(await january(ctx)).toEqual([]);
  });

  it('shows an Outlook series and an all-day Apple event', async () => {
    const ctx = f.user();
    expect(await read(ctx, corpus('outlook'))).toMatchObject({
      title: 'Point d’équipe',
      start: '2027-01-05T10:00:00',
      end: '2027-01-05T10:30:00',
      recurring: true,
      invitedAs: 'alice@un.test',
    });
    expect(await read(ctx, corpus('apple'))).toMatchObject({
      start: '2027-02-13',
      end: '2027-02-16',
      allDay: true,
    });
  });

  it('names an event at the same time, never the invitation itself', async () => {
    const ctx = f.user();
    const at = (start: string, end: string, title: string) =>
      f.calendar.createEvent(ctx, { title, start, end, allDay: false, timeZone: PARIS });
    await at('2027-01-12T13:00', '2027-01-12T14:00', 'Juste avant');
    await at('2027-01-12T15:00', '2027-01-12T16:00', 'Juste après');
    expect((await read(ctx, corpus()))?.conflict).toBeNull();
    await apply(ctx, corpus());
    expect((await read(ctx, corpus()))?.conflict).toBeNull();
    await at('2027-01-12T14:30', '2027-01-12T17:00', 'Dentiste');
    expect((await read(ctx, corpus()))?.conflict).toEqual({
      title: 'Dentiste',
      start: '2027-01-12T14:30:00',
    });
  });

  it('shows the answer of a guest, and nothing for other files', async () => {
    const ctx = f.user();
    const reply = corpus()
      .replace('METHOD:REQUEST', 'METHOD:REPLY')
      .replace(
        /ATTENDEE;CUTYPE[\s\S]*?mailto:alice@un\.test/,
        'ATTENDEE;PARTSTAT=DECLINED;CN=Zoé:mailto:zoe@example.org',
      );
    expect(await read(ctx, reply)).toMatchObject({
      method: 'reply',
      guest: { name: 'Zoé', email: 'zoe@example.org', answer: 'declined' },
    });
    for (const ics of [
      corpus().replace('METHOD:REQUEST', 'METHOD:COUNTER'),
      corpus().replace(/DTSTART.*\r\n/, 'DTSTART:garbage\r\n'),
      corpus().replace('SEQUENCE:0', 'ORGANIZER:mailto:autre@example.org\r\nSEQUENCE:0'),
      icsCorpus('google-export.ics'),
      'bonjour',
      '',
    ]) {
      expect(await read(ctx, ics)).toBeNull();
      await expect(apply(ctx, ics)).rejects.toBeInstanceOf(InvitationNotApplicableError);
    }
  });
});

describe('applyInvitation', () => {
  it('adds the event with my answer, then changes it without a second event', async () => {
    const ctx = f.user();
    const { eventId } = await apply(ctx, corpus(), 'tentative');
    expect((await january(ctx)).map((o) => o.title)).toEqual(['Réunion de chantier']);
    const calendars = await f.calendar.listCalendars(ctx);
    expect((await read(ctx, corpus()))?.existing).toEqual({
      eventId,
      calendarId: calendars[0]?.id,
      answer: 'tentative',
      state: 'current',
    });
    expect((await apply(ctx, corpus(), 'accepted')).eventId).toBe(eventId);
    expect((await read(ctx, corpus()))?.existing?.answer).toBe('accepted');
    expect(await january(ctx)).toHaveLength(1);
  });

  it('keeps neither the alarm nor the unknown properties of the sender', async () => {
    const ctx = f.user();
    const { eventId } = await apply(ctx, corpus());
    const event = await stored(ctx, eventId ?? '');
    expect(JSON.stringify(event)).not.toMatch(/victime@example|x-google-conference/i);
    expect(event.alerts ?? null).toBeNull();
    expect(event.description).toContain('https://meet.example.org/abc-defg-hij');
  });

  it('adds nothing when declined, and removes what was accepted before', async () => {
    const ctx = f.user();
    expect(await apply(ctx, corpus(), 'declined')).toEqual({ eventId: null });
    expect(await january(ctx)).toEqual([]);
    await apply(ctx, corpus(), 'accepted');
    expect(await apply(ctx, corpus(), 'declined')).toEqual({ eventId: null });
    expect(await january(ctx)).toEqual([]);
  });

  it('adds to the chosen calendar, or without an answer when I am not invited', async () => {
    const ctx = f.user();
    const other = await f.calendar.createCalendar(ctx, { name: 'Équipe', color: '#123456' });
    const ics = corpus().replaceAll('alice@un.test', 'autre@example.org');
    expect((await read(ctx, ics))?.invitedAs).toBeNull();
    await apply(ctx, ics, null, other.id);
    expect((await january(ctx)).map((o) => o.calendarId)).toEqual([other.id]);
    expect((await read(ctx, ics))?.existing?.answer).toBeNull();
  });

  it('keeps 20 participants of a large meeting, me and the organizer among them', async () => {
    const ctx = f.user();
    const crowd = Array.from(
      { length: 60 },
      (_, i) => `ATTENDEE;PARTSTAT=ACCEPTED:mailto:p${String(i)}@example.org\r\n`,
    ).join('');
    const { eventId } = await apply(ctx, corpus().replace('ATTENDEE;', `${crowd}ATTENDEE;`));
    const people = Object.values((await stored(ctx, eventId ?? '')).participants);
    expect(people).toHaveLength(20);
    const addresses = people.map((p) => p.calendarAddress);
    expect(addresses).toContain('mailto:alice@un.test');
    expect(addresses).toContain('mailto:paul@example.org');
  });

  it('applies an update on a click, keeping my alerts and my calendar', async () => {
    const ctx = f.user();
    const other = await f.calendar.createCalendar(ctx, { name: 'Équipe', color: null });
    const { eventId } = await apply(ctx, corpus(), 'accepted', other.id);
    const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
    const alerts = {
      a: { '@type': 'Alert', trigger: { '@type': 'OffsetTrigger', offset: '-PT5M' } },
    };
    await f.mail.jmap(ctx, 'calendars', using, [
      ['CalendarEvent/set', { update: { [eventId ?? '']: { alerts } } }, 's'],
    ]);
    const moved = next(corpus(), [
      ['DTSTART:20270112T130000Z', 'DTSTART:20270113T090000Z'],
      ['DTEND:20270112T140000Z', 'DTEND:20270113T100000Z'],
      ['LOCATION:Mairie\\, salle 2\r\n', ''],
    ]);
    expect((await read(ctx, moved))?.existing).toMatchObject({ state: 'newer' });
    // Rien n'a bougé avant le clic.
    expect((await january(ctx))[0]?.start).toBe('2027-01-12T14:00:00');
    expect((await apply(ctx, moved, 'tentative')).eventId).toBe(eventId);
    expect(await january(ctx)).toEqual([
      expect.objectContaining({ calendarId: other.id, start: '2027-01-13T10:00:00' }),
    ]);
    const event = await stored(ctx, eventId ?? '');
    expect(Object.keys(event.alerts as object)).toHaveLength(1);
    expect((await f.calendar.getEvent(ctx, eventId ?? '')).location).toBeNull();

    // L'ancienne version ne revient pas.
    expect((await read(ctx, corpus()))?.existing).toMatchObject({ state: 'outdated' });
    await expect(apply(ctx, corpus())).rejects.toBeInstanceOf(InvitationNotApplicableError);
    await expect(apply(ctx, corpus(), 'declined')).rejects.toBeInstanceOf(
      InvitationNotApplicableError,
    );
    await expect(apply(ctx, cancel(corpus()), null)).rejects.toBeInstanceOf(
      InvitationNotApplicableError,
    );
    expect(await january(ctx)).toHaveLength(1);
  });

  it('still answers and cancels after the event was edited elsewhere, without undoing the edit', async () => {
    const ctx = f.user();
    const { eventId } = await apply(ctx, corpus());
    const using = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:calendars'];
    const edit = (changes: object) =>
      f.mail.jmap(ctx, 'calendars', using, [
        ['CalendarEvent/set', { update: { [eventId ?? '']: changes } }, 's'],
      ]);
    // Redaté sans être changé : la même version.
    await edit({ updated: '2027-06-01T00:00:00Z' });
    expect((await read(ctx, corpus()))?.existing?.state).toBe('current');

    await edit({ title: 'Chantier, avec les plans', updated: '2027-06-02T00:00:00Z' });
    expect((await read(ctx, corpus()))?.existing).toMatchObject({
      state: 'edited',
      answer: 'accepted',
    });
    expect((await apply(ctx, corpus(), 'tentative')).eventId).toBe(eventId);
    expect(await january(ctx)).toEqual([
      expect.objectContaining({ title: 'Chantier, avec les plans' }),
    ]);
    expect((await read(ctx, corpus()))?.existing?.answer).toBe('tentative');
    // Sans réponse à noter, il n'y a rien à faire.
    await expect(apply(ctx, corpus(), null)).rejects.toBeInstanceOf(InvitationNotApplicableError);

    // Annulée sans changer de numéro de version, comme le font certains agendas.
    expect((await read(ctx, cancel(corpus())))?.existing?.state).toBe('edited');
    await apply(ctx, cancel(corpus()), null);
    expect(await january(ctx)).toEqual([]);
  });

  it('knows again an event without an organizer, and makes nobody its organizer', async () => {
    const ctx = f.user();
    const ticket = corpus()
      .replace('METHOD:REQUEST', 'METHOD:PUBLISH')
      .replace(/ORGANIZER.*\r\n/, '');
    expect(await read(ctx, ticket)).toMatchObject({ organizer: null, existing: null });
    const { eventId } = await apply(ctx, ticket, null);
    const event = await stored(ctx, eventId ?? '');
    expect(event.organizerCalendarAddress ?? null).toBeNull();
    expect(event).not.toHaveProperty('participants');
    expect((await read(ctx, ticket))?.existing?.state).toBe('current');
    // Rien ne prouve d'où vient une autre version, ni une annulation.
    const other = ticket.replace('Réunion de chantier', 'Autre chose');
    for (const ics of [other, cancel(ticket).replace('METHOD:PUBLISH', 'METHOD:CANCEL')]) {
      expect((await read(ctx, ics))?.existing?.state).toBe('other');
      await expect(apply(ctx, ics, null)).rejects.toBeInstanceOf(InvitationNotApplicableError);
    }
    expect(await january(ctx)).toHaveLength(1);
  });

  it('answers quickly about a series without an end', async () => {
    const ctx = f.user();
    const endless = corpus().replace('SEQUENCE:0', 'RRULE:FREQ=SECONDLY\r\nSEQUENCE:0');
    const started = performance.now();
    await read(ctx, endless);
    expect(performance.now() - started).toBeLessThan(5_000);
    const daily = corpus().replace('SEQUENCE:0', 'RRULE:FREQ=DAILY\r\nSEQUENCE:0');
    expect(await read(ctx, daily)).toMatchObject({
      recurring: true,
      recurrence: {
        frequency: 'daily',
        interval: 1,
        weekdays: [],
        firstDay: 'mo',
        count: null,
        until: null,
      },
    });
  });

  it('removes an event cancelled by a file that gives no date', async () => {
    const ctx = f.user();
    await apply(ctx, corpus());
    const bare = next(cancel(corpus())).replace(/DT(START|END).*\r\n/g, '');
    expect(await read(ctx, bare)).toMatchObject({ method: 'cancel', start: null });
    await apply(ctx, bare, null);
    expect(await january(ctx)).toEqual([]);
  });

  it('removes a cancelled event on a click, and nothing when it was never there', async () => {
    const ctx = f.user();
    const cancelled = next(cancel(corpus()));
    expect(await read(ctx, cancelled)).toMatchObject({ method: 'cancel', existing: null });
    expect(await apply(ctx, cancelled, null)).toEqual({ eventId: null });
    await apply(ctx, corpus());
    expect((await read(ctx, cancelled))?.existing?.state).toBe('newer');
    expect(await january(ctx)).toHaveLength(1);
    await apply(ctx, cancelled, null);
    expect(await january(ctx)).toEqual([]);
  });

  it('never touches an event of mine, or of another organizer, that has the same uid', async () => {
    const ctx = f.user();
    const uid = '4k1c9g6m8t2q5v7x@google.com';
    await f.calendar.createEvent(ctx, {
      uid,
      title: 'Le mien',
      start: '2027-01-12T09:00',
      end: '2027-01-12T10:00',
      allDay: false,
      timeZone: PARIS,
    });
    const second = f.user();
    await apply(second, corpus());
    const fake = next(corpus()).replaceAll('paul@example.org', 'pirate@example.org');
    for (const [who, ics] of [
      [ctx, corpus()],
      [ctx, next(cancel(corpus()))],
      [second, fake],
      [second, cancel(fake)],
    ] as const) {
      const before = await january(who);
      expect((await read(who, ics))?.existing?.state).toBe('other');
      for (const answer of ['accepted', 'declined', null] as const) {
        await expect(apply(who, ics, answer)).rejects.toBeInstanceOf(InvitationNotApplicableError);
      }
      expect(await january(who)).toEqual(before);
    }
  });

  it('does nothing for one date of a series, nor for a meeting I organize', async () => {
    const ctx = f.user();
    const single = corpus().replace('SEQUENCE:0', 'RECURRENCE-ID:20270112T130000Z\r\nSEQUENCE:0');
    expect(await read(ctx, single)).toMatchObject({ single: true });
    const own = corpus().replaceAll('paul@example.org', 'Contact@un.test');
    expect(await read(ctx, own)).toMatchObject({ mine: true });
    for (const ics of [single, cancel(single), own]) {
      await expect(apply(ctx, ics)).rejects.toBeInstanceOf(InvitationNotApplicableError);
    }
    expect(await january(ctx)).toEqual([]);
  });

  it('adds a whole series, its moved and removed dates included', async () => {
    const ctx = f.user();
    const series = corpus('outlook').replace(
      'CLASS:PUBLIC',
      'EXDATE;TZID=Romance Standard Time:20270112T100000\r\nCLASS:PUBLIC',
    );
    await apply(ctx, series);
    expect((await january(ctx)).map((o) => o.start)).toEqual([
      '2027-01-05T10:00:00',
      '2027-01-19T10:00:00',
      '2027-01-26T10:00:00',
    ]);
    expect((await read(ctx, series))?.existing?.state).toBe('current');
  });

  it('keeps each account to itself', async () => {
    const ctx = f.user();
    await apply(ctx, corpus());
    expect((await read(f.user(), corpus()))?.existing).toBeNull();
  });
});

it('says that a full mailbox cannot take the invitation (D-120)', async () => {
  await expect(apply(f.user(FULL_TENANT), corpus())).rejects.toBeInstanceOf(MailboxFullError);
});
