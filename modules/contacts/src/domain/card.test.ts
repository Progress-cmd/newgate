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
      address: {
        street: '12 rue de l’Église',
        locality: 'Lyon',
        postcode: '69002',
        country: 'France',
      },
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
        address: {
          street: '3 place Bellecour',
          locality: 'Lyon',
          postcode: '69002',
          country: 'France',
        },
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
