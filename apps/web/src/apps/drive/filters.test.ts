import { describe, expect, it } from 'vitest';
import { countFilters, filtersOf } from './filters.ts';

describe('search filters (D-130)', () => {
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
