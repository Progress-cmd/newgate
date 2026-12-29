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

  it('reads a number however it is written, letters included', () => {
    for (const [one, two, same] of [
      ['+33 (0)6 12 34 56 78', '0612345678', true],
      ['tel:+33612345678', '06 12 34 56 78', true],
      ['0033612345678', '+33612345678', true],
      ['1-800-FLOWERS', '1-800-CONTACTS', false],
      ['1-800-FLOWERS', '1-800-flowers', true],
    ] as const) {
      const pair = [card('1', 'Léa D.', phone(one)), card('2', 'Léa', phone(two))];
      expect(found(...pair), `${one} ${two}`).toHaveLength(same ? 1 : 0);
    }
  });

  it('proposes to keep a card that has a name', () => {
    const [set] = duplicatesOf(
      [
        card('1', '', { ...email('a@example.org'), ...phone('1') }),
        card('2', 'Léa', email('a@example.org')),
      ].map(toContactView),
      'fr',
    );
    expect(set?.contacts[0]?.id).toBe('2');
  });

  it('stays quick on a whole company behind one number', () => {
    const colleagues = Array.from({ length: 5000 }, (_, i) =>
      toContactView(card(String(i), `Prénom${String(i)} Nom${String(i)}`, phone('01 23 45 67 89'))),
    );
    const repeated = toContactView(
      card('r', 'Léa D.', {
        phones: Object.fromEntries(
          Array.from({ length: 4000 }, (_, i) => [`p${String(i)}`, { number: '01 23 45 67 89' }]),
        ),
      }),
    );
    const start = performance.now();
    expect(duplicatesOf([...colleagues, repeated, { ...repeated, id: 'r2' }], 'fr')).toHaveLength(
      1,
    );
    // Près de 90 s avant, `core` bloqué pour tout le monde.
    expect(performance.now() - start).toBeLessThan(2000);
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

  const pair = (one: Partial<JsCard>, two: Partial<JsCard>) =>
    mergeCards(card('1', 'Léa Durand', one), [card('2', 'Léa Durand', two)]);

  it('takes the name of another card when the kept one has none', () => {
    const name = { full: 'Léa Durand', components: [{ kind: 'given', value: 'Léa' }] };
    const { patch, merged, dropped } = mergeCards(card('1', '', email('a@example.org')), [
      card('2', '', { name }),
      card('3', 'Autre'),
    ]);
    expect(patch).toEqual({ name });
    expect(toContactView(merged).name.full).toBe('Léa Durand');
    expect(dropped).toEqual([{ field: 'name', value: 'Autre' }]);
  });

  it('completes a name, and tells the part it cannot take', () => {
    const parts = (...values: [string, string][]) => ({
      name: { full: 'Léa Durand', components: values.map(([kind, value]) => ({ kind, value })) },
    });
    const rich = parts(['given', 'Léa'], ['surname', 'Durand'], ['title', 'Dr']);
    expect(pair({}, rich).patch).toEqual({ name: rich.name });
    const told = pair(parts(['given', 'Léa'], ['surname', 'Durand']), rich);
    expect(told.patch).toEqual({});
    expect(told.dropped).toEqual([{ field: 'name', value: 'Léa Durand Dr' }]);
  });

  it('keeps the department, and tells every other company and job', () => {
    const orgs = (...list: unknown[]) =>
      ({
        organizations: Object.fromEntries(list.map((o, i) => [`k${String(i)}`, o])),
      }) as Partial<JsCard>;
    const compta = { name: 'Acme', units: [{ name: 'Compta' }] };
    expect(pair(orgs({ name: 'Acme' }), orgs(compta)).patch).toEqual({
      'organizations/k0': compta,
    });
    const achats = { name: 'ACME', units: [{ name: 'Achats' }] };
    expect(pair(orgs(compta), orgs(achats)).patch).toEqual({ 'organizations/o1': achats });
    expect(
      pair(orgs({ name: 'Acme' }), orgs({ name: 'Acme' }, { name: 'Globex' })).dropped,
    ).toEqual([{ field: 'organization', value: 'Globex' }]);
    // Rien à garder de préférence : tout vient.
    expect(pair({}, orgs({ name: 'Acme' }, { name: 'Globex' })).dropped).toEqual([]);
    const titles = (...names: string[]) => ({
      titles: Object.fromEntries(names.map((name, i) => [`k${String(i)}`, { name }])),
    });
    expect(pair(titles('Chef'), titles('Chef', 'Trésorier')).dropped).toEqual([
      { field: 'title', value: 'Trésorier' },
    ]);
  });

  it('completes a birthday piece by piece, and tells one it cannot join', () => {
    const born = (date: Record<string, unknown>) => ({
      anniversaries: { k: { kind: 'birth', date: { '@type': 'PartialDate', ...date } } },
    });
    const whole = { year: 1985, month: 4, day: 12 };
    for (const [one, two] of [
      [{ year: 1985 }, whole],
      [{ month: 4, day: 12 }, { year: 1985 }],
      [
        { year: 1604, month: 4, day: 12 },
        { year: 1985, month: 4 },
      ],
    ] as const) {
      const { merged, dropped } = pair(born(one), born(two));
      expect(toContactView(merged).birthday).toBe('1985-04-12');
      expect(dropped).toEqual([]);
    }
    expect(pair(born(whole), born({ year: 1985 }))).toMatchObject({ patch: {}, dropped: [] });
    expect(pair(born(whole), born({ year: 1990 })).dropped).toEqual([{ field: 'details' }]);
  });

  it('completes a line both cards have, without touching what it says', () => {
    const { patch } = pair(
      { emails: { k: { address: 'a@example.org' } } },
      { emails: { z: { address: 'A@example.org', contexts: { work: true }, label: 'Bureau' } } },
    );
    expect(patch).toEqual({
      'emails/k': { address: 'a@example.org', contexts: { work: true }, label: 'Bureau' },
    });
  });

  it('keeps apart what only looks the same', () => {
    const at = (number: string) => ({
      addresses: {
        k: {
          components: [
            { kind: 'number', value: number },
            { kind: 'name', value: 'rue A' },
          ],
        },
      },
    });
    expect(pair(at('12'), at('14')).patch).toEqual({ 'addresses/a1': at('14').addresses.k });
    expect(pair(at('12'), at('12')).patch).toEqual({});
    const note = (text: string) => ({ notes: { n: { note: text } } });
    expect(pair(note('code 1234'), note('123')).patch).toEqual({
      'notes/n/note': 'code 1234\n\n123',
    });
    expect(pair(note('Voisine\n\n123'), note('123')).patch).toEqual({});
    const remote = (uri: string) => ({ media: { m: { kind: 'photo', uri } } });
    expect(pair(remote('https://a.test/1'), remote('https://a.test/2')).dropped).toEqual([
      { field: 'photo' },
    ]);
  });

  it('carries what it knows how to carry, and tells that the rest is lost', () => {
    const speakToAs = { grammaticalGender: 'feminine' };
    expect(pair({}, { speakToAs })).toMatchObject({ patch: { speakToAs }, dropped: [] });
    expect(pair({ speakToAs: { grammaticalGender: 'neuter' } }, { speakToAs }).dropped).toEqual([
      { field: 'details' },
    ]);
    expect(pair({}, { localizations: { jp: {} } }).dropped).toEqual([{ field: 'details' }]);
    // Ce que Stalwart pose lui-même ne compte pas.
    expect(pair({}, { version: '1.0', '@type': 'Card', updated: 'x' }).dropped).toEqual([]);
  });

  it('never turns a person into a company, nor mixes the lines of three cards', () => {
    const lines = (...properties: unknown[][]) => ({ vCard: { properties } });
    const company = lines(['x-abshowas', {}, 'unknown', 'COMPANY']);
    expect(pair({}, company).patch).toEqual({});
    const item = (value: string) => lines(['x-b', { group: 'item1' }, 'unknown', value]);
    const { merged } = mergeCards(card('1', 'A'), [
      card('2', 'A', item('Mariage')),
      card('3', 'A', item('École')),
    ]);
    const groups = merged.vCard?.properties?.map((l) => (l[1] as { group: string }).group);
    expect(new Set(groups).size).toBe(2);
  });
});
