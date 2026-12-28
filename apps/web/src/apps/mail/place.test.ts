import { describe, expect, it } from 'vitest';
import { listOptions, viewOf } from './place.ts';

const NOW = new Date(2026, 11, 16, 15, 30);

describe('mail filters (D-130)', () => {
  it('reads what the history kept, and drops what it does not know', () => {
    const filters = {
      ...{ unread: true, attachment: true, from: 'Chloé', to: 'bob@autre.test' },
      ...{ when: { from: '2026-01-02', to: '' }, within: 'pro' },
    };
    const kept = { q: 'devis', filters, back: 'inbox' };
    expect(viewOf({ mailView: kept })).toEqual(kept);
    for (const odd of [undefined, null, {}, { mailView: 'x' }]) {
      expect(viewOf(odd)).toEqual({ q: '', filters: {}, back: null });
    }
    // Des filtres illisibles ne font pas perdre le texte.
    for (const odd of ['unread', { unread: 'oui' }, { from: 'x'.repeat(201) }, { when: 'hier' }]) {
      expect(viewOf({ mailView: { ...kept, filters: odd } })).toEqual({ ...kept, filters: {} });
    }
  });

  it('asks the server for every chosen filter', () => {
    expect(
      listOptions(
        { flagged: true, unread: true, from: 'a', to: 'b', when: 'year', within: 'x' },
        NOW,
      ),
    ).toEqual({
      ...{ filters: ['unread', 'flagged'], from: 'a', to: 'b', mailboxId: 'x' },
      since: new Date(2026, 0, 1).toISOString(),
    });
    expect(listOptions({}, NOW)).toEqual({});
  });
});
