import { describe, expect, it } from 'vitest';
import {
  cardPatch,
  contactChanges,
  contactInput,
  isGroup,
  photoPatch,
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
      emails: [{ key: 'k1', type: 'work', value: 'zoe@example.org' }],
      phones: [{ key: 'k1', type: 'mobile', value: '06 98 76 54 32' }],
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
      groups: [],
      photo: 'x',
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
        emails: Array.from({ length: 101 }, () => ({ type: 'home', value: 'a@b.c' })),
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
        {
          key: 'k2',
          type: 'work',
          box: 'BP 2',
          extra: 'Bât. C',
          street: '2 rue B',
          locality: 'Paris',
        },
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
      addresses: { k1: { components: [{ kind: 'floor', value: '3' }] } },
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

  it('removes one line and corrects the next one without mixing their labels', () => {
    const card: JsCard = {
      id: 'k',
      emails: {
        k1: { address: 'a@x.org', label: 'Asso' },
        k2: { address: 'b@x.org', label: 'Bureau' },
      },
      phones: {
        k1: { number: '1', features: { mobile: true }, label: 'Perso' },
        k2: { number: '1', contexts: { work: true }, features: { voice: true }, label: 'Bureau' },
      },
      links: { k1: { uri: 'https://a.org', label: 'A' }, k2: { uri: 'https://b.org', label: 'B' } },
    };
    expect(
      cardPatch(card, {
        emails: [{ key: 'k2', type: 'other', value: 'b2@x.org' }],
        phones: [{ key: 'k2', type: 'work', value: '1' }],
        websites: ['https://b2.org'],
      }),
    ).toEqual({
      'emails/k1': null,
      'emails/k2/address': 'b2@x.org',
      'phones/k1': null,
      // Un site n'a pas de clé : mieux vaut une étiquette perdue qu'une étiquette fausse.
      'links/k1': null,
      'links/k2': null,
      'links/l1': { uri: 'https://b2.org' },
    });
  });

  it('adds a new line instead of giving it the entry of a removed one', () => {
    const card: JsCard = { id: 'k', emails: { k1: { address: 'a@x.org', label: 'Asso' } } };
    expect(
      Object.keys(cardPatch(card, { emails: [{ type: 'home', value: 'new@x.org' }] })),
    ).toEqual(['emails/k1/address', 'emails/k1/contexts']);
    expect(
      cardPatch(
        { id: 'k', emails: { k1: { address: 'a@x.org' }, k2: { address: 'b@x.org' } } },
        {
          emails: [
            { key: 'k2', type: 'other', value: 'b@x.org' },
            { type: 'other', value: 'new@x.org' },
          ],
        },
      ),
    ).toEqual({ 'emails/k1': null, 'emails/e2': { address: 'new@x.org' } });
  });

  it('accepts back what another software wrote: street on two lines, short e-mail, long lists', () => {
    const card: JsCard = {
      id: 'k',
      emails: { k1: { address: 'a' } },
      addresses: { k1: { components: [{ kind: 'name', value: '12 rue A\nBât. B' }] } },
    };
    const { emails, addresses } = toContactView(card);
    expect(contactChanges.safeParse({ emails, addresses }).success).toBe(true);
    const many = Array.from({ length: 40 }, () => ({ type: 'other', value: '1'.repeat(150) }));
    expect(contactChanges.safeParse({ phones: many }).success).toBe(true);
  });

  it('leaves one photo only, and keeps a logo', () => {
    const card: JsCard = {
      id: 'k',
      media: {
        k1: { kind: 'photo', blobId: 'a' },
        k2: { kind: 'photo', blobId: 'b' },
        k3: { kind: 'logo', blobId: 'c' },
      },
    };
    expect(photoPatch(card, { blobId: 'n', mediaType: 'image/png' })).toEqual({
      media: {
        k3: { kind: 'logo', blobId: 'c' },
        m1: { kind: 'photo', blobId: 'n', mediaType: 'image/png' },
      },
    });
    expect(photoPatch(card, null)).toEqual({ media: { k3: { kind: 'logo', blobId: 'c' } } });
  });

  it('drops the ready-made label and the map point of an address that changed', () => {
    const card: JsCard = {
      id: 'k',
      addresses: {
        k1: {
          full: '1 rue A, Lyon',
          coordinates: 'geo:45.7,4.8',
          components: [{ kind: 'locality', value: 'Lyon' }],
        },
      },
    };
    expect(
      cardPatch(card, { addresses: [{ key: 'k1', type: 'other', locality: 'Metz' }] }),
    ).toEqual({
      'addresses/k1/components': [{ kind: 'locality', value: 'Metz' }],
      'addresses/k1/full': null,
      'addresses/k1/coordinates': null,
    });
    expect(cardPatch(card, { addresses: [{ key: 'k1', type: 'home', locality: 'Lyon' }] })).toEqual(
      {
        'addresses/k1/contexts': { private: true },
      },
    );
  });

  it('keeps the hidden parts of an address whose shown fields were emptied', () => {
    const card: JsCard = {
      id: 'k',
      addresses: {
        k1: {
          components: [
            { kind: 'floor', value: '3' },
            { kind: 'locality', value: 'Lyon' },
          ],
        },
        k2: { components: [{ kind: 'locality', value: 'Metz' }] },
      },
    };
    expect(
      cardPatch(card, {
        addresses: [
          { key: 'k1', type: 'other' },
          { key: 'k2', type: 'other' },
        ],
      }),
    ).toEqual({
      'addresses/k1/components': [{ kind: 'floor', value: '3' }],
      'addresses/k2': null,
    });
  });

  it('leaves a nickname with a comma alone when it did not change', () => {
    const card: JsCard = { id: 'k', nicknames: { k1: { name: 'Jim, Jr' } } };
    expect(cardPatch(card, { nickname: 'Jim, Jr' })).toEqual({});
  });
});
