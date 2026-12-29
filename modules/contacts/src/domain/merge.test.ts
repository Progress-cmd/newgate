import { describe, expect, it } from 'vitest';
import { type JsCard, toContactView } from './card.ts';
import { duplicatesOf, mergeCards } from './merge.ts';

const card = (id: string, full: string, over: Partial<JsCard> = {}): JsCard => ({
  id,
  uid: `u-${id}`,
  name: { full },
  addressBookIds: { b: true },
  ...over,
});
const email = (...values: string[]) => ({
  emails: Object.fromEntries(values.map((address, i) => [`e${String(i + 1)}`, { address }])),
});
const phone = (number: string) => ({ phones: { p1: { number } } });
const found = (...cards: JsCard[]) =>
  duplicatesOf(cards.map(toContactView), 'fr').map(({ reasons, contacts }) => [
    reasons.join('+'),
    ...contacts.map((c) => c.id).sort(),
  ]);

describe('duplicates', () => {
  it('finds the same address, whatever its case, and the same name, whatever its order', () => {
    expect(
      found(
        card('1', 'Léa Durand', email('lea@example.org')),
        card('2', 'L. D.', email('LEA@example.org')),
        card('3', 'Bob Martin'),
        card('4', 'martin  BÔB'),
        card('5', 'Zoé'),
        card('6', 'Zoé'),
      ),
    ).toEqual([
      ['name', '3', '4'],
      ['email', '1', '2'],
    ]);
  });

  it('finds the same phone, national or international, only between names that share a word', () => {
    expect(
      found(
        card('1', 'Léa Durand', phone('06 12 34 56 78')),
        card('2', 'Léa', phone('+33 6 12 34 56 78')),
        card('3', 'Paul Durant', phone('0612345678')),
      ),
    ).toEqual([['phone', '1', '2']]);
    // Même fin, deux pays : deux numéros.
    expect(
      found(
        card('1', 'Léa Durand', phone('+33 612345678')),
        card('2', 'Léa Durand X', phone('+34 612345678')),
      ),
    ).toEqual([]);
  });

  it('puts the same person in one set, the fullest card first', () => {
    const [set] = duplicatesOf(
      [
        card('1', 'Léa Durand', email('a@example.org')),
        card('2', 'Léa D.', { ...email('a@example.org', 'b@example.org'), ...phone('1') }),
        card('3', 'Léa Durand'),
      ].map(toContactView),
      'fr',
    );
    expect(set?.reasons).toEqual(['email', 'name']);
    expect(set?.contacts.map((c) => c.id)).toEqual(['2', '1', '3']);
  });
});

describe('merge', () => {
  it('gathers every line once, and keeps the first card for what is unique', () => {
    const { patch, merged, dropped } = mergeCards(
      card('1', 'Léa Durand', {
        ...email('lea@example.org'),
        ...phone('06 12 34 56 78'),
        organizations: { o: { name: 'Acme' } },
        notes: { n: { note: 'Voisine' } },
        keywords: { Famille: true },
      }),
      [
        card('2', 'Léa D.', {
          ...email('LEA@example.org', 'pro@example.org'),
          ...phone('+33612345678'),
          organizations: { o: { name: 'Globex' } },
          titles: { t: { name: 'Directrice', kind: 'title' } },
          notes: { n: { note: 'Joue du piano' } },
          keywords: { Chorale: true, Famille: true },
          links: { l: { uri: 'https://lea.example.org' } },
        }),
      ],
    );
    expect(patch).toEqual({
      'emails/e2': { address: 'pro@example.org' },
      titles: { t1: { name: 'Directrice', kind: 'title' } },
      'notes/n/note': 'Voisine\n\nJoue du piano',
      'keywords/Chorale': true,
      links: { l1: { uri: 'https://lea.example.org' } },
    });
    const view = toContactView(merged);
    expect(view).toMatchObject({
      id: '1',
      name: { full: 'Léa Durand' },
      organization: 'Acme',
      title: 'Directrice',
      groups: ['Famille', 'Chorale'],
      websites: ['https://lea.example.org'],
    });
    expect(view.emails.map((e) => e.value)).toEqual(['lea@example.org', 'pro@example.org']);
    expect(dropped).toEqual([
      { field: 'name', value: 'Léa D.' },
      { field: 'organization', value: 'Globex' },
    ]);
  });

  it('completes a birthday without its year, and says when two differ', () => {
    const born = (date: Record<string, unknown>) => ({
      anniversaries: { k1: { kind: 'birth', date } },
    });
    const a = card('1', 'A', born({ '@type': 'PartialDate', month: 4, day: 12 }));
    const same = mergeCards(a, [card('2', 'A', born({ year: 1985, month: 4, day: 12 }))]);
    expect(toContactView(same.merged).birthday).toBe('1985-04-12');
    expect(same.dropped).toEqual([]);
    const other = mergeCards(a, [card('2', 'A', born({ year: 1985, month: 5, day: 1 }))]);
    expect(other.patch).toEqual({});
    expect(other.dropped).toEqual([{ field: 'birthday', value: '1985-05-01' }]);
  });

  it('takes the photo of another card only when there is none, and tells the one left', () => {
    const photo = (blobId: string) => ({ media: { m: { kind: 'photo', blobId } } });
    expect(mergeCards(card('1', 'A'), [card('2', 'A', photo('x'))]).patch).toEqual({
      media: { m1: { kind: 'photo', blobId: 'x' } },
    });
    const both = mergeCards(card('1', 'A', photo('x')), [card('2', 'A', photo('y'))]);
    expect(both.patch).toEqual({});
    expect(both.dropped).toEqual([{ field: 'photo' }]);
  });

  it('keeps what NewGate does not show', () => {
    const { patch } = mergeCards(
      card('1', 'A', {
        vCard: {
          properties: [
            ['version', {}, 'unknown', '3.0'],
            ['x-a', { group: 'item1' }, 'unknown', '1'],
          ],
        },
      }),
      [
        card('2', 'A', {
          onlineServices: { k1: { uri: 'xmpp:a@example.org' } },
          relatedTo: { 'urn:uuid:z': { relation: { friend: true } } },
          titles: { r: { name: 'Chef', kind: 'role' } },
          vCard: {
            properties: [
              ['version', {}, 'unknown', '4.0'],
              ['x-b', { group: 'item1' }, 'unknown', '2'],
              ['x-phonetic-first-name', {}, 'unknown', 'A'],
            ],
          },
        }),
      ],
    );
    expect(patch).toEqual({
      onlineServices: { o1: { uri: 'xmpp:a@example.org' } },
      relatedTo: { 'urn:uuid:z': { relation: { friend: true } } },
      titles: { t1: { name: 'Chef', kind: 'role' } },
      'vCard/properties': [
        ['version', {}, 'unknown', '3.0'],
        ['x-a', { group: 'item1' }, 'unknown', '1'],
        ['x-b', { group: 'item1-2' }, 'unknown', '2'],
      ],
    });
  });

  it('never loses in silence a second entry that is not shown', () => {
    const one = {
      titles: { r: { name: 'Chef', kind: 'role' } },
      anniversaries: { w: { kind: 'wedding', date: { year: 2010, month: 6, day: 5 } } },
      media: { l: { kind: 'logo', uri: 'https://a.example.org/l.png' } },
      addresses: { a: { full: '1 rue A' } },
      organizations: { o: { units: [{ name: 'Achats' }] } },
    };
    const two = {
      titles: { r: { name: 'Trésorière', kind: 'role' } },
      anniversaries: { w: { kind: 'wedding', date: { year: 2020, month: 6, day: 5 } } },
      media: { l: { kind: 'logo', uri: 'https://b.example.org/l.png' } },
      addresses: { a: { full: '2 rue B' } },
      organizations: { o: { name: 'Acme' } },
    };
    const { merged, dropped } = mergeCards(card('1', 'A', one), [card('2', 'A', two)]);
    for (const property of Object.keys(one)) {
      expect(Object.keys(merged[property] as object), property).toHaveLength(2);
    }
    expect(dropped).toEqual([]);
    // Les mêmes, eux, ne se doublent pas.
    expect(mergeCards(card('1', 'A', one), [card('2', 'A', one)]).patch).toEqual({});
  });
});
