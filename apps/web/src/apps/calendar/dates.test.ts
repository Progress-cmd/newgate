import { describe, expect, it } from 'vitest';
import type { Occurrence } from '../../lib/api.ts';
import { inEventZone } from './dates.ts';

const inZone = (timeZone: string) => ({ timeZone, allDay: false }) as Occurrence;

describe('dragged times', () => {
  it('refuses an hour the clock change skips, as the form does', () => {
    // À Paris, le 28 mars 2027, on passe de 2 h à 3 h.
    for (const end of ['2027-03-28T03:00:00', '2027-03-28T04:00:00']) {
      expect(() =>
        inEventZone(inZone('Europe/Paris'), { start: '2027-03-28T02:00:00', end }, 'Europe/Paris'),
      ).toThrow(expect.objectContaining({ type: '/problems/nonexistent-local-time' }));
    }
  });

  it('says the same instants in the zone of the event', () => {
    expect(
      inEventZone(
        inZone('America/New_York'),
        { start: '2027-03-28T15:00:00', end: '2027-03-28T16:00:00' },
        'Europe/Paris',
      ),
    ).toEqual({ start: '2027-03-28T09:00:00', end: '2027-03-28T10:00:00' });
  });
});
