import { describe, expect, it } from 'vitest';
import type { JsEvent } from './event.ts';
import { matchesEvent, searchResults } from './search.ts';

const event = (id: string, start: string, over: Partial<JsEvent> = {}): JsEvent => ({
  id,
  title: id,
  start,
  duration: 'PT1H',
  timeZone: 'Europe/Paris',
  calendarIds: { b: true },
  ...over,
});

describe('event search', () => {
  it('finds each word in the title, the place or the description, whatever the accents and case', () => {
    const js = event('Réunion de rentrée', '2027-01-05T09:00:00', {
      locations: { a: { name: 'Salle Été' }, b: { name: 'Zoom' } },
      description: 'Ordre du jour',
    });
    for (const q of ['reun', 'RENTREE ete', 'zoom', 'ordre  salle', ' ']) {
      expect(matchesEvent(js, q), q).toBe(true);
    }
    const phone = event('Réunion d’équipe', '2027-01-05T09:00:00', { description: 'Œuvre' });
    for (const q of ["d'équipe", 'oeuvre', 'd’equipe'])
      expect(matchesEvent(phone, q), q).toBe(true);
    for (const q of ['réunions', 'rentrée hiver']) expect(matchesEvent(js, q), q).toBe(false);
  });

  it('puts what is coming first, nearest first, then the past, latest first', () => {
    const now = new Date('2027-01-10T12:00:00Z');
    const weekly = (over: object) => ({ recurrenceRule: { frequency: 'weekly', ...over } });
    const found = searchResults(
      [
        event('hier', '2027-01-09T09:00:00'),
        event('demain', '2027-01-11T09:00:00'),
        event('ancien', '2020-01-05T09:00:00'),
        event('en cours', '2027-01-10T12:30:00'),
        event('bientôt', '2027-01-10T18:00:00'),
        event('série', '2026-01-05T09:00:00', weekly({})),
        event('série finie', '2026-01-05T09:00:00', weekly({ until: '2026-06-01T23:59:59' })),
        event('dix fois', '2026-01-05T09:00:00', weekly({ count: 10 })),
        event('cent fois', '2026-01-06T09:00:00', weekly({ count: 100 })),
      ],
      'Europe/Paris',
      now,
      100,
    );
    expect(found.map((r) => [r.title, r.past])).toEqual([
      ['série', false],
      ['cent fois', false],
      ['en cours', false],
      ['bientôt', false],
      ['demain', false],
      ['hier', true],
      ['dix fois', true],
      ['série finie', true],
      ['ancien', true],
    ]);
  });

  it('never calls a series past while it may go on', () => {
    const rule = (start: string, recurrenceRule: object, now: string) =>
      searchResults(
        [event('x', `${start}T09:00:00`, { recurrenceRule })],
        'Europe/Paris',
        new Date(`${now}T12:00:00Z`),
        1,
      )[0]?.past;
    const days = ['mo', 'tu', 'we', 'th', 'fr'].map((day) => ({ day }));
    const monthly = { frequency: 'monthly', count: 12 };
    expect(rule('2027-01-04', { frequency: 'daily', byDay: days, count: 100 }, '2027-02-01')).toBe(
      false,
    );
    expect(rule('2027-01-29', { ...monthly, byDay: days, bySetPosition: [-1] }, '2027-06-01')).toBe(
      false,
    );
    expect(rule('2027-01-31', monthly, '2028-03-01')).toBe(false);
    expect(rule('2024-02-29', { frequency: 'yearly', count: 3 }, '2028-01-01')).toBe(false);
    expect(rule('2027-01-05', monthly, '2028-03-01')).toBe(true);
  });

  it('ends a series of chosen dates with the last one', () => {
    const js = event('x', '2020-01-05T09:00:00', {
      recurrenceOverrides: { '2020-03-05T09:00:00': {}, '2020-04-05T09:00:00': { excluded: true } },
    });
    const past = (now: string) =>
      searchResults([js], 'Europe/Paris', new Date(`${now}T12:00:00Z`), 1)[0]?.past;
    expect([past('2020-03-01'), past('2020-03-10')]).toEqual([false, true]);
  });

  it('is not over before a date moved later', () => {
    const js = event('x', '2027-01-04T09:00:00', {
      recurrenceRule: { frequency: 'weekly', until: '2027-01-11T23:59:59' },
      recurrenceOverrides: { '2027-01-11T09:00:00': { start: '2027-02-20T09:00:00' } },
    });
    expect(searchResults([js], 'Europe/Paris', new Date('2027-02-10T12:00:00Z'), 1)[0]?.past).toBe(
      false,
    );
  });

  it('keeps the first results only', () => {
    const now = new Date('2027-01-10T12:00:00Z');
    const events = ['2027-01-09', '2027-02-01', '2020-01-01', '2027-01-20'].map((day) =>
      event(day, `${day}T09:00:00`),
    );
    const titles = searchResults(events, 'Europe/Paris', now, 3).map((r) => r.title);
    expect(titles).toEqual(['2027-01-20', '2027-02-01', '2027-01-09']);
  });

  it('gives the hours of the reader, the place and the repetition', () => {
    const [found] = searchResults(
      [
        event('Appel', '2027-03-16T09:00:00', {
          timeZone: 'America/New_York',
          locations: { a: { name: 'Zoom' } },
          recurrenceRule: { frequency: 'daily', count: 3 },
        }),
      ],
      'Europe/Paris',
      new Date('2027-01-01T00:00:00Z'),
      100,
    );
    expect(found).toMatchObject({
      eventId: 'Appel',
      occurrenceId: 'Appel',
      start: '2027-03-16T14:00:00',
      location: 'Zoom',
      recurring: true,
      recurrence: { frequency: 'daily', count: 3 },
      past: false,
    });
  });
});
