import { describe, expect, it } from 'vitest';
import {
  cardPatch,
  contactInput,
  isGroup,
  type JsCard,
  matches,
  sortContacts,
  toContactView,
  toJsCard,
} from './card.ts';

const zoe: JsCard = {
  id: 'b',
  '@type': 'Card',
  uid: 'icloud-zoe-1',
  name: {
    full: 'Zoé Martin',
    components: [
      { kind: 'title', value: 'Dr' },
      { kind: 'surname', value: 'Martin' },
      { kind: 'given', value: 'Zoé' },
    ],
    isOrdered: true,
  },
  emails: { k1: { address: 'zoe@example.org', contexts: { work: true }, pref: 1 } },
  phones: { k1: { number: '06 98 76 54 32', features: { mobile: true, voice: true } } },
  addresses: {
    k1: {
      contexts: { private: true },
      components: [
        { kind: 'name', value: '12 rue de l’Église' },
        { kind: 'locality', value: 'Lyon' },
        { kind: 'postcode', value: '69002' },
        { kind: 'country', value: 'France' },
      ],
    },
  },
  organizations: { o1: { name: 'Acme' } },
  notes: { n1: { note: 'Voisine' } },
  anniversaries: { k1: { kind: 'birth', date: { '@type': 'PartialDate', year: 1990 } } },
  media: { k1: { kind: 'photo', blobId: 'x' } },
  addressBookIds: { b: true },
};

describe('contact view', () => {
  it('reads name, emails, phones, address, organization and note', () => {
    expect(toContactView(zoe)).toEqual({
      id: 'b',
      addressBookId: 'b',
      name: { given: 'Zoé', family: 'Martin', full: 'Zoé Martin' },
      emails: [{ type: 'work', value: 'zoe@example.org' }],
      phones: [{ type: 'mobile', value: '06 98 76 54 32' }],
      addresses: [
        {
          key: 'k1',
          type: 'home',
          street: '12 rue de l’Église',
          locality: 'Lyon',
          postcode: '69002',
          country: 'France',
        },
      ],
      websites: [],
      photo: expect.stringMatching(/^[0-9a-f]{16}$/) as string,
      organization: 'Acme',
      note: 'Voisine',
    });
  });

  it('builds the full name when the card has none', () => {
    const card: JsCard = {
      id: 'c',
      name: {
        components: [
          { kind: 'given', value: 'Jean' },
          { kind: 'surname', value: 'Valjean' },
        ],
      },
    };
    expect(toContactView(card).name).toEqual({
      given: 'Jean',
      family: 'Valjean',
      full: 'Jean Valjean',
    });
  });

  it('recognises groups of vCard 4 and of Apple', () => {
    expect(isGroup({ id: 'd', kind: 'group' })).toBe(true);
    expect(
      isGroup({
        id: 'e',
        vCard: { properties: [['x-addressbookserver-kind', {}, 'unknown', 'group']] },
      }),
    ).toBe(true);
    expect(isGroup(zoe)).toBe(false);
  });
});

describe('contact search and sort', () => {
  const view = toContactView({
    id: 'h',
    name: { full: 'Hélène Durand', components: [] },
    emails: { e: { address: 'hd@example.org' } },
  });

  it('finds Hélène Durand with « helene » and « dur », case and accents ignored', () => {
    expect(matches(view, 'helene')).toBe(true);
    expect(matches(view, 'dur')).toBe(true);
    expect(matches(view, 'HÉLÈNE dur')).toBe(true);
    expect(matches(view, 'hd@example')).toBe(true);
    expect(matches(view, 'martin')).toBe(false);
  });

  it('sorts with Intl.Collator in the given language', () => {
    const names = ['Zoé Martin', 'Ève Abel', 'Eva Adam', 'Émile Zola', 'zélie Roux'];
    const views = names.map((full, i) => toContactView({ id: String(i), name: { full } }));
    expect(sortContacts(views, 'fr').map((v) => v.name.full)).toEqual(
      [...names].sort(new Intl.Collator('fr').compare),
    );
  });
});

describe('contact writes', () => {
  it('writes N and FN: name components and the full name, and keeps the phone as typed', () => {
    const input = contactInput.parse({
      name: { given: 'Jean', family: 'Valjean' },
      emails: [{ type: 'home', value: 'jean@example.org' }],
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });
    expect(toJsCard(input)).toMatchObject({
      '@type': 'Card',
      kind: 'individual',
      name: {
        full: 'Jean Valjean',
        components: [
          { kind: 'given', value: 'Jean' },
          { kind: 'surname', value: 'Valjean' },
        ],
      },
      emails: { e1: { address: 'jean@example.org', contexts: { private: true } } },
      phones: { p1: { number: '+33 6 12 34 56 78', features: { mobile: true } } },
    });
  });

  it('refuses a contact without any name, and oversized lists', () => {
    expect(() => contactInput.parse({ name: {}, emails: [], phones: [] })).toThrow();
    expect(() =>
      contactInput.parse({
        name: { full: 'x' },
        emails: Array.from({ length: 21 }, () => ({ type: 'home', value: 'a@b.c' })),
        phones: [],
      }),
    ).toThrow();
  });

  it('patches only what changed and keeps the other name parts, photo and birthday', () => {
    expect(cardPatch(zoe, { name: { given: 'Zoë' } })).toEqual({
      'name/components': [
        { kind: 'title', value: 'Dr' },
        { kind: 'surname', value: 'Martin' },
        { kind: 'given', value: 'Zoë' },
      ],
      'name/full': 'Zoë Martin',
    });
    expect(cardPatch(zoe, { name: { given: 'Zoé', family: 'Martin' } })).toEqual({});
  });

  it('writes the whole map when a card has no e-mail or phone yet (no patch under a missing parent)', () => {
    const bare = Object.fromEntries(
      Object.entries(zoe).filter(([key]) => key !== 'emails' && key !== 'phones'),
    ) as JsCard;
    const patch = cardPatch(bare, {
      emails: [{ type: 'work', value: 'zoe@example.org' }],
      phones: [{ type: 'mobile', value: '+33 6 12 34 56 78' }],
    });
    expect(Object.keys(patch).sort()).toEqual(['emails', 'phones']);
    expect(Object.values(patch.emails as object)).toEqual([
      expect.objectContaining({ address: 'zoe@example.org' }),
    ]);
    expect(Object.values(patch.phones as object)).toEqual([
      expect.objectContaining({ number: '+33 6 12 34 56 78' }),
    ]);
    expect(cardPatch(bare, { emails: [], phones: [] })).toEqual({});
  });

  it('changes one phone in place and adds or removes the others', () => {
    expect(
      cardPatch(zoe, {
        phones: [
          { type: 'mobile', value: '07 00 00 00 00' },
          { type: 'work', value: '01 02 03 04 05' },
        ],
      }),
    ).toEqual({
      'phones/k1/number': '07 00 00 00 00',
      'phones/p2': {
        number: '01 02 03 04 05',
        contexts: { work: true },
        features: { voice: true },
      },
    });
    expect(cardPatch(zoe, { phones: [] })).toEqual({ 'phones/k1': null });
    expect(cardPatch(zoe, { emails: [{ type: 'home', value: 'zoe@example.org' }] })).toEqual({
      'emails/k1/contexts': { private: true },
    });
  });

  it('patches the address, the organization and the note in place', () => {
    expect(
      cardPatch(zoe, {
        addresses: [
          {
            key: 'k1',
            type: 'home',
            street: '3 place Bellecour',
            locality: 'Lyon',
            postcode: '69002',
            country: 'France',
          },
        ],
        organization: 'Globex',
        note: null,
      }),
    ).toEqual({
      'addresses/k1/components': [
        { kind: 'name', value: '3 place Bellecour' },
        { kind: 'locality', value: 'Lyon' },
        { kind: 'postcode', value: '69002' },
        { kind: 'country', value: 'France' },
      ],
      'organizations/o1/name': 'Globex',
      'notes/n1': null,
    });
  });
});

/** Fiche complète, telle que Stalwart la rend (fait 64). */
const lea: JsCard = {
  id: 'l',
  name: { full: 'Léa Roux', components: [] },
  nicknames: { k1: { name: 'Lé' }, k2: { name: 'Lélé', contexts: { work: true } } },
  titles: {
    k1: { name: 'Cheffe', kind: 'role', organizationId: 'k1' },
    k2: { name: 'Directrice', kind: 'title' },
  },
  organizations: { k1: { name: 'Acme', units: [{ name: 'Ventes' }] } },
  links: {
    k1: { uri: 'https://a.example.org' },
    k2: { uri: 'https://b.example.org', label: 'Blog' },
    k3: { uri: 'https://c.example.org', kind: 'contact' },
  },
  anniversaries: {
    k1: { kind: 'wedding', date: { '@type': 'PartialDate', year: 2010, month: 6, day: 5 } },
    k2: { kind: 'birth', date: { '@type': 'PartialDate', year: 1985, month: 4, day: 12 } },
  },
  addresses: {
    k1: {
      contexts: { private: true },
      components: [
        { kind: 'name', value: '1 rue A' },
        { kind: 'locality', value: 'Lyon' },
      ],
    },
    k2: {
      contexts: { work: true },
      components: [
        { kind: 'postOfficeBox', value: 'BP 2' },
        { kind: 'apartment', value: 'Bât. C' },
        { kind: 'name', value: '2 rue B' },
        { kind: 'locality', value: 'Paris' },
      ],
    },
  },
};
const birth = (date: Record<string, unknown>): JsCard => ({
  id: 'b',
  anniversaries: { k1: { kind: 'birth', date } },
});

describe('complete cards', () => {
  it('reads nicknames, the title, websites, every address and the birthday', () => {
    expect(toContactView(lea)).toMatchObject({
      nickname: 'Lé, Lélé',
      title: 'Directrice',
      websites: ['https://a.example.org', 'https://b.example.org'],
      birthday: '1985-04-12',
      addresses: [
        { key: 'k1', type: 'home', street: '1 rue A', locality: 'Lyon' },
        { key: 'k2', type: 'work', extra: 'Bât. C', street: '2 rue B', locality: 'Paris' },
      ],
    });
  });

  it('reads a birthday without a year, Apple’s year 1604 and a timestamp', () => {
    const read = (date: Record<string, unknown>) => toContactView(birth(date)).birthday;
    expect(read({ '@type': 'PartialDate', month: 4, day: 2 })).toBe('--04-02');
    expect(read({ '@type': 'PartialDate', year: 1604, month: 4, day: 2 })).toBe('--04-02');
    expect(read({ '@type': 'Timestamp', utc: '1985-04-12T00:00:00Z' })).toBe('1985-04-12');
    expect(read({ '@type': 'PartialDate', year: 1985 })).toBeUndefined();
    // Une date impossible, venue d'ailleurs, n'est pas montrée.
    expect(read({ '@type': 'PartialDate', month: 2, day: 31 })).toBeUndefined();
  });

  it('tells a stored photo from a remote one, and never gives the remote address', () => {
    const remote = toContactView({
      id: 'r',
      media: { k1: { kind: 'photo', uri: 'https://pist.example.org/p.png' } },
    });
    expect(remote).toMatchObject({ remotePhoto: true });
    expect(remote.photo).toBeUndefined();
    expect(JSON.stringify(remote)).not.toContain('pist.example.org');
    const logo = toContactView({ id: 'g', media: { k1: { kind: 'logo', blobId: 'x' } } });
    expect(logo.photo).toBeUndefined();
  });

  it('finds a contact by nickname and by title', () => {
    expect(matches(toContactView(lea), 'lele')).toBe(true);
    expect(matches(toContactView(lea), 'directrice')).toBe(true);
  });

  it('writes a new card with every field', () => {
    const input = contactInput.parse({
      name: { given: 'Léa' },
      nickname: 'Lé, Lélé',
      title: 'Directrice',
      websites: ['https://a.example.org'],
      birthday: '--02-29',
      addresses: [
        { type: 'home', street: '1 rue A' },
        { type: 'other', locality: 'Nice' },
      ],
    });
    expect(toJsCard(input)).toMatchObject({
      nicknames: { n1: { name: 'Lé' }, n2: { name: 'Lélé' } },
      titles: { t1: { name: 'Directrice', kind: 'title' } },
      links: { l1: { uri: 'https://a.example.org' } },
      anniversaries: {
        b1: { kind: 'birth', date: { '@type': 'PartialDate', month: 2, day: 29 } },
      },
      addresses: {
        a1: { contexts: { private: true }, components: [{ kind: 'name', value: '1 rue A' }] },
        a2: { components: [{ kind: 'locality', value: 'Nice' }] },
      },
    });
  });

  it('refuses impossible birthdays', () => {
    for (const birthday of ['1985-02-29', '--02-30', '--13-01', '0000-01-01', '12/04/1985', '']) {
      expect(contactInput.safeParse({ name: { given: 'x' }, birthday }).success, birthday).toBe(
        false,
      );
    }
    expect(contactInput.safeParse({ name: { given: 'x' }, birthday: '1984-02-29' }).success).toBe(
      true,
    );
  });

  it('writes nothing when nothing changed', () => {
    const view = toContactView(lea);
    expect(
      cardPatch(lea, {
        nickname: view.nickname ?? null,
        title: view.title ?? null,
        websites: view.websites,
        birthday: view.birthday ?? null,
        addresses: view.addresses,
      }),
    ).toEqual({});
  });

  it('changes each field in place', () => {
    expect(
      cardPatch(lea, {
        nickname: 'Lé, Lola',
        title: 'Présidente',
        birthday: '--04-13',
        websites: ['https://a.example.org', 'https://z.example.org'],
      }),
    ).toEqual({
      'nicknames/k2/name': 'Lola',
      'titles/k2/name': 'Présidente',
      'anniversaries/k2/date': { '@type': 'PartialDate', month: 4, day: 13 },
      'links/k2/uri': 'https://z.example.org',
    });
    expect(cardPatch(lea, { nickname: null, title: null, birthday: null, websites: [] })).toEqual({
      'nicknames/k1': null,
      'nicknames/k2': null,
      'titles/k2': null,
      'anniversaries/k2': null,
      'links/k1': null,
      'links/k2': null,
    });
  });

  it('keeps Apple’s way of leaving out the year, and drops it when a year comes', () => {
    const apple = birth({ '@type': 'PartialDate', year: 1604, month: 4, day: 12 });
    expect(cardPatch(apple, { birthday: '--04-13' })).toEqual({
      'anniversaries/k1/date': { '@type': 'PartialDate', year: 1604, month: 4, day: 13 },
    });
    // `X-APPLE-OMIT-YEAR` tient à l'entrée : elle est remplacée entière.
    expect(cardPatch(apple, { birthday: '1990-04-12' })).toEqual({
      'anniversaries/k1': null,
      'anniversaries/b1': {
        kind: 'birth',
        date: { '@type': 'PartialDate', year: 1990, month: 4, day: 12 },
      },
    });
  });

  it('removes one address without moving the hidden parts of the others', () => {
    const [, work] = toContactView(lea).addresses;
    expect(cardPatch(lea, { addresses: work === undefined ? [] : [work] })).toEqual({
      'addresses/k1': null,
    });
    expect(cardPatch(lea, { addresses: [{ ...work, type: 'other', locality: 'Metz' }] })).toEqual({
      'addresses/k1': null,
      'addresses/k2/contexts': null,
      'addresses/k2/components': [
        { kind: 'postOfficeBox', value: 'BP 2' },
        { kind: 'apartment', value: 'Bât. C' },
        { kind: 'name', value: '2 rue B' },
        { kind: 'locality', value: 'Metz' },
      ],
    });
  });

  it('adds an address, and ignores an unknown or repeated key', () => {
    const addresses = toContactView(lea).addresses;
    const patch = cardPatch(lea, {
      addresses: [
        ...addresses,
        { key: 'k2', type: 'home', locality: 'Nice' },
        { key: 'zz', type: 'home', locality: 'Brest' },
      ],
    });
    expect(Object.keys(patch)).toEqual(['addresses/a3', 'addresses/a4']);
  });

  it('keeps an address that shows nothing', () => {
    const card: JsCard = {
      id: 'p',
      addresses: { k1: { components: [{ kind: 'postOfficeBox', value: 'BP 2' }] } },
    };
    expect(toContactView(card).addresses).toEqual([]);
    expect(cardPatch(card, { addresses: [] })).toEqual({});
  });

  it('removes the first e-mail or phone without moving the labels of the next ones', () => {
    const card: JsCard = {
      id: 'e',
      emails: { k1: { address: 'a@x.org' }, k2: { address: 'b@x.org', label: 'Asso' } },
      phones: {
        k1: { number: '1', features: { mobile: true } },
        k2: { number: '2', features: { mobile: true }, pref: 1 },
      },
    };
    expect(
      cardPatch(card, {
        emails: [{ type: 'other', value: 'b@x.org' }],
        phones: [{ type: 'mobile', value: '2' }],
      }),
    ).toEqual({ 'emails/k1': null, 'phones/k1': null });
  });

  it('gives two added lines two different keys', () => {
    const card: JsCard = { id: 'f', phones: { p2: { number: '1', features: { voice: true } } } };
    const patch = cardPatch(card, {
      phones: ['1', '2', '3'].map((value) => ({ type: 'other' as const, value })),
    });
    expect(Object.values(patch)).toEqual([
      expect.objectContaining({ number: '2' }),
      expect.objectContaining({ number: '3' }),
    ]);
  });
});
