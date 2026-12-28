import { describe, expect, it } from 'vitest';
import { periodBounds } from './filters.ts';

const at = (iso: string | undefined) => (iso === undefined ? undefined : new Date(iso));
/** Un mercredi, l'après-midi. */
const NOW = new Date(2026, 11, 16, 15, 30);

describe('periods of a search (D-130)', () => {
  it('counts periods in whole days of the device', () => {
    const since = (when: 'week' | 'month' | 'year') => at(periodBounds(when, NOW).since);
    expect(since('week')).toEqual(new Date(2026, 11, 10));
    expect(since('month')).toEqual(new Date(2026, 10, 17));
    expect(since('year')).toEqual(new Date(2026, 0, 1));
    expect(periodBounds('week', NOW).before).toBeUndefined();
    // La même demande toute la journée : rien n'est relu pour une minute de plus.
    expect(periodBounds('week', new Date(2026, 11, 16, 0, 1))).toEqual(periodBounds('week', NOW));
  });

  it('includes both chosen days, and leaves an empty side open', () => {
    const both = periodBounds({ from: '2026-03-28', to: '2026-03-29' }, NOW);
    expect(at(both.since)).toEqual(new Date(2026, 2, 28));
    expect(at(both.before)).toEqual(new Date(2026, 2, 30));
    expect(periodBounds({ from: '', to: '2026-12-31' }, NOW)).toEqual({
      before: new Date(2027, 0, 1).toISOString(),
    });
    expect(periodBounds(undefined, NOW)).toEqual({});
  });
});
