import { describe, expect, it } from 'vitest';
import { countFilters, filtersOf, searchBounds } from './filters.ts';

const at = (iso: string | undefined) => (iso === undefined ? undefined : new Date(iso));
/** Un mercredi, l'après-midi. */
const NOW = new Date(2026, 11, 16, 15, 30);

describe('search filters (D-130)', () => {
  it('counts periods in whole days of the device', () => {
    const since = (when: 'week' | 'month' | 'year') => at(searchBounds(when, NOW).since);
    expect(since('week')).toEqual(new Date(2026, 11, 10));
    expect(since('month')).toEqual(new Date(2026, 10, 17));
    expect(since('year')).toEqual(new Date(2026, 0, 1));
    expect(searchBounds('week', NOW).before).toBeUndefined();
    // La même demande toute la journée : rien n'est relu pour une minute de plus.
    expect(searchBounds('week', new Date(2026, 11, 16, 0, 1))).toEqual(searchBounds('week', NOW));
  });

  it('includes both chosen days, and leaves an empty side open', () => {
    const both = searchBounds({ from: '2026-03-28', to: '2026-03-29' }, NOW);
    expect(at(both.since)).toEqual(new Date(2026, 2, 28));
    expect(at(both.before)).toEqual(new Date(2026, 2, 30));
    expect(searchBounds({ from: '', to: '2026-12-31' }, NOW)).toEqual({
      before: new Date(2027, 0, 1).toISOString(),
    });
    expect(searchBounds(undefined, NOW)).toEqual({});
  });

  it('reads what the history kept, and drops what it does not know', () => {
    const kept = {
      type: 'folder',
      when: { from: '2026-01-02', to: '' },
      owner: { id: 'u1', name: 'Chloé' },
      within: { id: 'n1', name: 'Photos' },
    };
    expect(filtersOf(kept)).toEqual(kept);
    expect(countFilters(filtersOf(kept))).toBe(4);
    for (const odd of [undefined, null, 'x', { type: 'exe' }, { when: { from: 'hier', to: '' } }]) {
      expect(filtersOf(odd)).toEqual({});
    }
  });
});
