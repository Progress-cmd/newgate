import { describe, expect, it } from 'vitest';
import {
  ChangedDatesError,
  eventInput,
  eventPatch,
  ReadOnlyRecurrenceError,
  toEventView,
  toJsEvent,
  toOccurrence,
  type JsEvent,
} from './event.ts';
import type { Recurrence } from './recurrence.ts';
import { EndBeforeStartError, InvalidTimeZoneError, NonexistentLocalTimeError } from './time.ts';

const every = (frequency: Recurrence['frequency'], over: Partial<Recurrence> = {}): Recurrence => ({
  frequency,
  interval: 1,
  weekdays: [],
  firstDay: 'mo',
  count: null,
  until: null,
  ...over,
});

const timed = (start: string, end: string, timeZone = 'Europe/Paris') =>
  eventInput.parse({ title: 'Réunion', start, end, allDay: false, timeZone });

const stored = (js: Partial<JsEvent>): JsEvent => ({
  id: 'e1',
  '@type': 'Event',
  uid: 'u1',
  title: 'Réunion',
  calendarIds: { b: true },
  ...js,
});

describe('event input', () => {
  it('writes 10:00–11:00 in Paris on 28 March 2027 as a local start, the zone and one hour', () => {
    expect(toJsEvent(timed('2027-03-28T10:00', '2027-03-28T11:00'))).toMatchObject({
      '@type': 'Event',
      title: 'Réunion',
      start: '2027-03-28T10:00:00',
      timeZone: 'Europe/Paris',
      duration: 'PT1H',
      showWithoutTime: false,
    });
  });

  it('writes an all-day event as dates without a time zone (VALUE=DATE)', () => {
    const input = eventInput.parse({
      title: 'Congés',
      start: '2027-01-15',
      end: '2027-01-16',
      allDay: true,
      timeZone: 'America/Los_Angeles',
    });
    expect(toJsEvent(input)).toMatchObject({
      start: '2027-01-15T00:00:00',
      showWithoutTime: true,
      duration: 'P1D',
      timeZone: null,
    });
  });

  it('measures the duration in exact time across a time change', () => {
    // 28 mars 2027 : de 1 h à 4 h à Paris ne dure que deux heures.
    expect(toJsEvent(timed('2027-03-28T01:00', '2027-03-28T04:00')).duration).toBe('PT2H');
  });

  it('writes the repetition and the reminders of a new event', () => {
    const input = eventInput.parse({
      title: 'Réunion',
      start: '2027-03-28T10:00',
      end: '2027-03-28T11:00',
      allDay: false,
      timeZone: 'Europe/Paris',
      recurrence: { frequency: 'weekly', weekdays: ['su', 'we'], until: null },
      alerts: [10],
    });
    expect(toJsEvent(input)).toMatchObject({
      recurrenceRule: { frequency: 'weekly', byDay: [{ day: 'we' }, { day: 'su' }] },
      alerts: { n1: { trigger: { offset: '-PT10M' } } },
    });
    expect(toJsEvent({ ...input, alerts: [] })).not.toHaveProperty('alerts');
    expect(() =>
      toJsEvent({ ...input, recurrence: every('weekly', { weekdays: ['mo'] }) }),
    ).toThrow(RangeError);
  });

  it('refuses an end before the start, or equal to it', () => {
    expect(() => toJsEvent(timed('2027-03-28T11:00', '2027-03-28T10:00'))).toThrow(
      EndBeforeStartError,
    );
    expect(() => toJsEvent(timed('2027-03-28T10:00', '2027-03-28T10:00'))).toThrow(
      EndBeforeStartError,
    );
    const allDay = eventInput.parse({
      title: 'x',
      start: '2027-01-15',
      end: '2027-01-15',
      allDay: true,
      timeZone: 'UTC',
    });
    expect(() => toJsEvent(allDay)).toThrow(EndBeforeStartError);
  });

  it('refuses 02:30 in Paris on 28 March 2027 and an unknown zone', () => {
    expect(() => toJsEvent(timed('2027-03-28T02:30', '2027-03-28T03:30'))).toThrow(
      NonexistentLocalTimeError,
    );
    expect(() => toJsEvent(timed('2027-03-28T10:00', '2027-03-28T11:00', 'Mars/Olympus'))).toThrow(
      InvalidTimeZoneError,
    );
  });

  it('refuses a time on an all-day event, a date on a timed one, and oversized text', () => {
    const base = { title: 'x', timeZone: 'UTC' };
    expect(() =>
      eventInput.parse({ ...base, start: '2027-01-15T10:00', end: '2027-01-16', allDay: true }),
    ).toThrow();
    expect(() =>
      eventInput.parse({ ...base, start: '2027-01-15', end: '2027-01-16', allDay: false }),
    ).toThrow();
    expect(() =>
      eventInput.parse({
        ...base,
        title: 'x'.repeat(501),
        start: '2027-01-15',
        end: '2027-01-16',
        allDay: true,
      }),
    ).toThrow();
  });
});

describe('event views', () => {
  it('shows 9:00 in New York on 16 March 2027 at 14:00 in Paris', () => {
    const js = stored({
      start: '2027-03-16T09:00:00',
      timeZone: 'America/New_York',
      duration: 'PT1H',
    });
    expect(toOccurrence(js, 'Europe/Paris')).toMatchObject({
      start: '2027-03-16T14:00:00',
      end: '2027-03-16T15:00:00',
      allDay: false,
      timeZone: 'America/New_York',
    });
    expect(toEventView(js)).toMatchObject({
      start: '2027-03-16T09:00:00',
      end: '2027-03-16T10:00:00',
      timeZone: 'America/New_York',
    });
  });

  it('keeps an all-day event of 15 January 2027 on that day in Los Angeles and Auckland', () => {
    const js = stored({ start: '2027-01-15T00:00:00', showWithoutTime: true, duration: 'P1D' });
    for (const zone of ['America/Los_Angeles', 'Pacific/Auckland']) {
      expect(toOccurrence(js, zone)).toMatchObject({
        start: '2027-01-15',
        end: '2027-01-16',
        allDay: true,
        timeZone: null,
      });
    }
  });

  it('shows a floating time at the same wall time everywhere', () => {
    const js = stored({ start: '2027-01-15T08:00:00', duration: 'PT30M' });
    expect(toOccurrence(js, 'Pacific/Auckland')).toMatchObject({
      start: '2027-01-15T08:00:00',
      end: '2027-01-15T08:30:00',
      timeZone: null,
    });
  });

  it('reads the instance of a series and its base event', () => {
    const js = stored({
      id: 'h19ttuaaaaae',
      baseEventId: 'e',
      recurrenceId: '2027-01-11T09:00:00',
      start: '2027-01-11T10:00:00',
      timeZone: 'Europe/Paris',
      duration: 'PT30M',
    });
    expect(toOccurrence(js, 'Europe/Paris')).toMatchObject({
      eventId: 'e',
      occurrenceId: 'h19ttuaaaaae',
      start: '2027-01-11T10:00:00',
      recurring: true,
    });
  });

  it('takes the first location and the description', () => {
    const js = stored({
      start: '2027-01-15T08:00:00',
      timeZone: 'UTC',
      locations: { k: { '@type': 'Location', name: 'Salle Émile-Zola' } },
      description: 'Ordre du jour',
    });
    expect(toEventView(js)).toMatchObject({
      location: 'Salle Émile-Zola',
      description: 'Ordre du jour',
      calendarId: 'b',
      recurring: false,
      // Sans durée : JSCalendar vaut PT0S.
      end: '2027-01-15T08:00:00',
    });
  });
});

describe('event patch', () => {
  const js = stored({
    start: '2027-03-28T10:00:00',
    timeZone: 'Europe/Paris',
    duration: 'PT1H',
    locations: { 'a/b': { '@type': 'Location', name: 'Salle 1' } },
    alerts: { k1: { '@type': 'Alert' } },
  });

  it('writes only the title when only the title changes', () => {
    expect(eventPatch(js, { title: 'Nouveau titre' })).toEqual({ title: 'Nouveau titre' });
  });

  it('writes nothing for a value that did not change', () => {
    expect(eventPatch(js, { title: 'Réunion', start: '2027-03-28T10:00' })).toEqual({});
  });

  it('renames the first location in place', () => {
    expect(eventPatch(js, { location: 'Salle 2' })).toEqual({ 'locations/a~1b/name': 'Salle 2' });
    expect(eventPatch(js, { location: null })).toEqual({ 'locations/a~1b': null });
    expect(
      eventPatch(stored({ start: '2027-03-28T10:00:00', timeZone: 'UTC' }), { location: 'Ici' }),
    ).toEqual({
      locations: { l1: { '@type': 'Location', name: 'Ici' } },
    });
  });

  it('moves the event: start and duration only', () => {
    expect(eventPatch(js, { start: '2027-03-28T14:00', end: '2027-03-28T16:00' })).toEqual({
      start: '2027-03-28T14:00:00',
      duration: 'PT2H',
    });
  });

  it('turns it into an all-day event', () => {
    expect(eventPatch(js, { allDay: true, start: '2027-03-28', end: '2027-03-29' })).toEqual({
      start: '2027-03-28T00:00:00',
      duration: 'P1D',
      timeZone: null,
      showWithoutTime: true,
    });
  });

  it('checks the merged times', () => {
    expect(() => eventPatch(js, { end: '2027-03-28T09:00' })).toThrow(EndBeforeStartError);
  });

  const weekly = stored({
    ...js,
    recurrenceRule: {
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      until: '2027-06-30T23:59:59',
    },
  });

  it('refuses to change the rule of a series written elsewhere, even to remove it', () => {
    const rich = stored({
      ...js,
      recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly', byDay: [{ day: 'mo' }] },
    });
    expect(() => eventPatch(rich, { recurrence: null })).toThrow(ReadOnlyRecurrenceError);
    expect(eventPatch(rich, { title: 'Autre' })).toEqual({ title: 'Autre' });
  });

  it('keeps a time zone it does not know when only the hours change', () => {
    const odd = stored({ start: '2027-03-28T10:00:00', duration: 'PT1H', timeZone: 'Custom/Zone' });
    expect(eventPatch(odd, { start: '2027-03-28T11:00', end: '2027-03-28T12:00' })).toEqual({
      start: '2027-03-28T11:00:00',
    });
  });

  it('writes, changes and removes a simple recurrence', () => {
    expect(eventPatch(js, { recurrence: every('daily') })).toEqual({
      recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'daily' },
    });
    expect(eventPatch(weekly, { recurrence: every('weekly', { until: '2027-06-30' }) })).toEqual(
      {},
    );
    expect(eventPatch(weekly, { recurrence: null })).toEqual({ recurrenceRule: null });
    expect(() => eventPatch(js, { recurrence: every('daily', { until: '2027-03-27' }) })).toThrow(
      EndBeforeStartError,
    );
  });

  it('moves a whole simple series, and keeps its last day in the shape of its dates', () => {
    expect(
      eventPatch(weekly, { allDay: true, start: '2027-03-28', end: '2027-03-29' }),
    ).toMatchObject({ showWithoutTime: true, recurrenceRule: { until: '2027-06-30T00:00:00' } });
    expect(() =>
      eventPatch(weekly, { start: '2027-07-01T10:00', end: '2027-07-01T11:00' }),
    ).toThrow(EndBeforeStartError);
  });

  it('changes the text of a series written elsewhere, never its dates', () => {
    const series = [
      stored({ ...js, recurrenceRule: { frequency: 'weekly', byDay: [{ day: 'mo' }] } }),
      stored({ ...js, recurrenceRule: { frequency: 'monthly', byMonthDay: [1, 15] } }),
      // Fin le 30 juin à 8 h : l'occurrence de 10 h ce jour-là n'a pas lieu.
      stored({ ...js, recurrenceRule: { frequency: 'weekly', until: '2027-06-30T08:00:00' } }),
    ];
    for (const one of series) {
      expect(toEventView(one).fixedDates).toBe(true);
      expect(eventPatch(one, { title: 'x' })).toEqual({ title: 'x' });
      expect(eventPatch(one, { start: js.start })).toEqual({});
      expect(() => eventPatch(one, { start: '2027-03-28T09:00' })).toThrow(ReadOnlyRecurrenceError);
      expect(() => eventPatch(one, { recurrence: every('yearly') })).toThrow(
        ReadOnlyRecurrenceError,
      );
    }
  });

  // Le 28 mars 2027 est un dimanche.
  const twice = stored({
    ...js,
    recurrenceRule: {
      frequency: 'weekly',
      interval: 2,
      byDay: [{ day: 'we' }, { day: 'su' }],
      count: 10,
    },
  });

  it('changes the days, the interval and the end of a richer series', () => {
    const now = every('weekly', { interval: 2, weekdays: ['we', 'su'], count: 10 });
    expect(toEventView(twice)).toMatchObject({ recurrence: now, fixedDates: false });
    expect(eventPatch(twice, { recurrence: { ...now, weekdays: ['su', 'we'] } })).toEqual({});
    expect(eventPatch(twice, { recurrence: { ...now, weekdays: [], interval: 1 } })).toEqual({
      recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'weekly', count: 10 },
    });
    expect(() => eventPatch(twice, { recurrence: { ...now, weekdays: ['we'] } })).toThrow(
      RangeError,
    );
  });

  it('keeps what an older page does not send', () => {
    expect(
      eventPatch(twice, { recurrence: { frequency: 'weekly', until: '2027-06-30' } }),
    ).toMatchObject({
      recurrenceRule: {
        interval: 2,
        byDay: [{ day: 'we' }, { day: 'su' }],
        until: '2027-06-30T23:59:59',
      },
    });
    expect(eventPatch(twice, { recurrence: { frequency: 'daily', until: null } })).toEqual({
      recurrenceRule: { '@type': 'RecurrenceRule', frequency: 'daily' },
    });
  });

  it('takes the day of the start along when the series moves', () => {
    expect(eventPatch(twice, { start: '2027-03-29T10:00', end: '2027-03-29T11:00' })).toEqual({
      start: '2027-03-29T10:00:00',
      recurrenceRule: {
        '@type': 'RecurrenceRule',
        frequency: 'weekly',
        interval: 2,
        byDay: [{ day: 'mo' }, { day: 'we' }],
        count: 10,
      },
    });
  });

  it('changes the reminders of any event, even of a series written elsewhere', () => {
    const rich = stored({
      ...js,
      recurrenceRule: { frequency: 'monthly', byMonthDay: [1, 15] },
      alerts: { k1: { trigger: { offset: '-PT10M' } } },
    });
    expect(toEventView(rich)).toMatchObject({ alerts: [10], otherAlerts: 0 });
    expect(eventPatch(rich, { alerts: [] })).toEqual({ 'alerts/k1': null });
    expect(eventPatch(rich, { alerts: [10] })).toEqual({});
  });

  describe('one date of a series', () => {
    const one = stored({
      ...js,
      id: 'h1',
      start: '2027-04-04T10:00:00',
      baseEventId: 'e1',
      recurrenceId: '2027-04-04T10:00:00',
      locations: { l1: { name: 'Salle' } },
      alerts: { k1: { trigger: { offset: '-PT10M' } } },
    });

    it('belongs to its series, and its own dates change', () => {
      expect(toEventView(one)).toMatchObject({
        single: true,
        recurring: true,
        recurrence: null,
        fixedDates: false,
      });
      expect(toEventView(weekly).single).toBe(false);
    });

    it('changes its text, its place and its hours', () => {
      expect(
        eventPatch(one, {
          title: 'Autre',
          location: 'Ailleurs',
          start: '2027-04-05T14:00',
          end: '2027-04-05T14:30',
          allDay: false,
          timeZone: 'Europe/Paris',
        }),
      ).toEqual({
        title: 'Autre',
        'locations/l1/name': 'Ailleurs',
        start: '2027-04-05T14:00:00',
        duration: 'PT30M',
      });
    });

    it('keeps the time zone of its series, even a floating one', () => {
      const floating = { ...one, timeZone: null };
      expect(
        eventPatch(floating, {
          start: '2027-04-04T12:00',
          end: '2027-04-04T13:00',
          timeZone: 'Europe/Paris',
        }),
      ).toEqual({ start: '2027-04-04T12:00:00' });
    });

    it('leaves to the series what one date cannot have', () => {
      for (const changes of [
        { recurrence: null },
        { recurrence: every('daily') },
        // Stalwart ignorerait ce rappel sans le dire.
        { alerts: [5] },
        { allDay: true, start: '2027-04-04', end: '2027-04-05' },
      ]) {
        expect(() => eventPatch(one, changes)).toThrow(ReadOnlyRecurrenceError);
      }
      expect(eventPatch(one, { alerts: [10] })).toEqual({});
    });
  });

  describe('a series with dates changed one by one', () => {
    const moved = { start: '2027-04-13T14:00:00', title: 'Déplacée' };
    const recurrenceOverrides = {
      '2027-04-04T10:00:00': { excluded: true },
      '2027-04-11T10:00:00': moved,
      // Ajoutée par un autre logiciel, à une heure à elle.
      '2027-04-14T18:00:00': {},
    };
    const series = stored({ ...weekly, recurrenceOverrides });
    const rule = every('weekly', { until: '2027-06-30' });

    it('keeps them when only the hours change', () => {
      expect(toEventView(series).fixedDates).toBe(false);
      expect(eventPatch(series, { start: '2027-03-28T09:00', end: '2027-03-28T10:30' })).toEqual({
        start: '2027-03-28T09:00:00',
        duration: 'PT1H30M',
        recurrenceRule: expect.objectContaining({ until: '2027-06-30T23:59:59' }) as unknown,
        recurrenceOverrides: {
          '2027-04-04T09:00:00': { excluded: true },
          // Sa durée était celle de la série : elle la garde.
          '2027-04-11T09:00:00': { ...moved, duration: 'PT1H' },
          '2027-04-14T18:00:00': {},
        },
      });
      expect(eventPatch(series, { end: '2027-03-28T12:00' })).toMatchObject({
        recurrenceOverrides: {
          ...recurrenceOverrides,
          '2027-04-11T10:00:00': { ...moved, duration: 'PT1H' },
        },
      });
    });

    it('asks when two dates of the same day would become one', () => {
      expect(() =>
        eventPatch(
          stored({
            ...weekly,
            recurrenceOverrides: {
              '2027-04-11T10:00:00': { excluded: true },
              '2027-04-11T18:00:00': {},
            },
          }),
          { start: '2027-03-28T18:00', end: '2027-03-28T19:00' },
        ),
      ).toThrow(ChangedDatesError);
    });

    it('keeps a date added after the end of the series', () => {
      const added = { ...recurrenceOverrides, '2027-07-14T10:00:00': {} };
      const late = stored({ ...weekly, recurrenceOverrides: added });
      expect(
        eventPatch(late, { start: '2027-03-28T09:00', end: '2027-03-28T10:00' }),
      ).toHaveProperty(['recurrenceOverrides', '2027-07-14T09:00:00']);
      expect(eventPatch(late, { recurrence: { ...rule, until: '2027-07-04' } })).not.toHaveProperty(
        'recurrenceOverrides',
      );
    });

    it('keeps those before a new end, asks before losing others, and keeps all when it goes on for longer', () => {
      const early = { recurrence: { ...rule, until: '2027-04-10' } };
      expect(() => eventPatch(series, early)).toThrow(ChangedDatesError);
      expect(eventPatch(series, { ...early, resetDates: true })).toMatchObject({
        recurrenceOverrides: { '2027-04-04T10:00:00': { excluded: true } },
      });
      // Une date déjà supprimée n'est pas une perte.
      const gone = stored({
        ...weekly,
        recurrenceOverrides: { '2027-04-04T10:00:00': { excluded: true } },
      });
      expect(eventPatch(gone, { recurrence: { ...rule, until: '2027-04-01' } })).toMatchObject({
        recurrenceOverrides: null,
      });
      for (const until of ['2027-05-30', '2027-12-31', null]) {
        expect(eventPatch(series, { recurrence: { ...rule, until } })).not.toHaveProperty(
          'recurrenceOverrides',
        );
      }
    });

    it('asks before putting them back in line, when the days or the repetition change', () => {
      const counted = stored({
        ...js,
        recurrenceRule: { frequency: 'weekly', count: 10 },
        recurrenceOverrides,
      });
      const cases: [JsEvent, Parameters<typeof eventPatch>[1]][] = [
        [series, { start: '2027-03-29T10:00', end: '2027-03-29T11:00' }],
        [series, { start: '2027-03-28', end: '2027-03-29', allDay: true }],
        [series, { recurrence: { ...rule, interval: 2 } }],
        [series, { recurrence: null }],
        // Quelles dates tombent hors des cinq premières : seul Stalwart sait déplier la règle.
        [counted, { recurrence: every('weekly', { count: 5 }) }],
        [series, { recurrence: every('weekly', { count: 5 }) }],
      ];
      for (const [event, changes] of cases) {
        expect(() => eventPatch(event, changes)).toThrow(ChangedDatesError);
        expect(eventPatch(event, { ...changes, resetDates: true })).toMatchObject({
          recurrenceOverrides: null,
        });
      }
      expect(
        eventPatch(counted, { recurrence: every('weekly', { count: 12 }) }),
      ).not.toHaveProperty('recurrenceOverrides');
      // Rien à demander sans date changée, ni quand seul le texte change.
      expect(eventPatch(series, { title: 'x', resetDates: true })).toEqual({ title: 'x' });
      expect(eventPatch(weekly, { recurrence: null, resetDates: true })).toEqual({
        recurrenceRule: null,
      });
    });
  });
});
