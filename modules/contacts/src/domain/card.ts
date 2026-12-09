// Contacts : format de l'API NewGate, correspondance avec JSContact (Stalwart, RFC 9553), recherche
// sans accents et correctif minimal (D-58). Le numéro de téléphone est gardé tel que saisi.
import { z } from 'zod';

/** Carte JSContact telle que Stalwart la rend (propriétés inconnues gardées telles quelles). */
export interface JsCard {
  id: string;
  '@type'?: string;
  uid?: string;
  kind?: string;
  name?: { full?: string; components?: { kind: string; value: string }[]; [key: string]: unknown };
  emails?: Record<
    string,
    { address?: string; contexts?: Record<string, boolean>; [k: string]: unknown }
  >;
  phones?: Record<
    string,
    {
      number?: string;
      contexts?: Record<string, boolean>;
      features?: Record<string, boolean>;
      [k: string]: unknown;
    }
  >;
  addresses?: Record<
    string,
    { components?: { kind: string; value: string }[]; [k: string]: unknown }
  >;
  organizations?: Record<string, { name?: string; [k: string]: unknown }>;
  notes?: Record<string, { note?: string; [k: string]: unknown }>;
  addressBookIds?: Record<string, boolean>;
  vCard?: { properties?: unknown[][] };
  [key: string]: unknown;
}

export const EMAIL_TYPES = ['home', 'work', 'other'] as const;
export const PHONE_TYPES = ['mobile', 'home', 'work', 'fax', 'other'] as const;
export type EmailType = (typeof EMAIL_TYPES)[number];
export type PhoneType = (typeof PHONE_TYPES)[number];

export interface Address {
  street?: string | undefined;
  locality?: string | undefined;
  region?: string | undefined;
  postcode?: string | undefined;
  country?: string | undefined;
}

export interface ContactView {
  id: string;
  addressBookId: string;
  name: { given?: string; family?: string; full: string };
  emails: { type: EmailType; value: string }[];
  phones: { type: PhoneType; value: string }[];
  address?: Address;
  organization?: string;
  note?: string;
}

/** Composants d'adresse que l'API expose, dans l'ordre d'écriture. */
const ADDRESS_KINDS = [
  ['street', 'name'],
  ['locality', 'locality'],
  ['region', 'region'],
  ['postcode', 'postcode'],
  ['country', 'country'],
] as const;

const line = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .regex(/^[^\p{Cc}]*$/u);
const text = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^(?:[^\p{Cc}]|[\n\r\t])*$/u);
const jmapId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const nameSchema = z
  .object({ given: line(200).optional(), family: line(200).optional(), full: line(400).optional() })
  .strict();
const emailsSchema = z
  .array(z.object({ type: z.enum(EMAIL_TYPES), value: line(320).min(3) }).strict())
  .max(20);
const phonesSchema = z
  .array(z.object({ type: z.enum(PHONE_TYPES), value: line(64).min(1) }).strict())
  .max(20);
const addressSchema = z
  .object({
    street: line(500).optional(),
    locality: line(200).optional(),
    region: line(200).optional(),
    postcode: line(32).optional(),
    country: line(200).optional(),
  })
  .strict();

const hasName = (n: {
  given?: string | undefined;
  family?: string | undefined;
  full?: string | undefined;
}) => [n.given, n.family, n.full].some((v) => v !== undefined && v !== '');

/** Corps de `POST /contacts`. */
export const contactInput = z
  .object({
    addressBookId: jmapId.optional(),
    name: nameSchema.refine(hasName, 'name'),
    emails: emailsSchema.default([]),
    phones: phonesSchema.default([]),
    address: addressSchema.nullable().optional(),
    organization: line(200).nullable().optional(),
    note: text(10_000).nullable().optional(),
  })
  .strict();
export type ContactInput = z.infer<typeof contactInput>;

/** Corps de `PATCH /contacts/{id}` : seuls les champs présents changent ; `name` se fusionne. */
export const contactChanges = z
  .object({
    name: nameSchema,
    emails: emailsSchema,
    phones: phonesSchema,
    address: addressSchema.nullable(),
    organization: line(200).nullable(),
    note: text(10_000).nullable(),
  })
  .partial()
  .strict();
export type ContactChanges = z.infer<typeof contactChanges>;

const first = <T>(map: Record<string, T> | null | undefined): [string, T] | undefined =>
  map == null ? undefined : Object.entries(map)[0];
const componentOf = (card: JsCard, kind: string) =>
  card.name?.components?.find((c) => c.kind === kind)?.value;
const joinName = (given?: string, family?: string) =>
  [given, family].filter((v) => v !== undefined && v !== '').join(' ');

function emailType(contexts: Record<string, boolean> | undefined): EmailType {
  if (contexts?.work === true) return 'work';
  if (contexts?.private === true) return 'home';
  return 'other';
}

function phoneType(p: { contexts?: Record<string, boolean>; features?: Record<string, boolean> }) {
  if (p.features?.fax === true) return 'fax';
  if (p.features?.mobile === true) return 'mobile';
  if (p.contexts?.work === true) return 'work';
  if (p.contexts?.private === true) return 'home';
  return 'other';
}

const emailContexts = (type: EmailType) =>
  type === 'work' ? { work: true } : type === 'home' ? { private: true } : null;

function phoneShape(type: PhoneType): {
  contexts: Record<string, boolean> | null;
  features: Record<string, boolean>;
} {
  switch (type) {
    case 'mobile':
      return { contexts: null, features: { mobile: true } };
    case 'fax':
      return { contexts: null, features: { fax: true } };
    case 'work':
      return { contexts: { work: true }, features: { voice: true } };
    case 'home':
      return { contexts: { private: true }, features: { voice: true } };
    default:
      return { contexts: null, features: { voice: true } };
  }
}

const withoutNull = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

function addressOf(components: { kind: string; value: string }[] | undefined): Address {
  const address: Address = {};
  for (const [field, kind] of ADDRESS_KINDS) {
    const value = components
      ?.filter((c) => c.kind === kind)
      .map((c) => c.value)
      .join(' ');
    if (value !== undefined && value !== '') address[field] = value;
  }
  return address;
}

function addressComponents(address: Address): { kind: string; value: string }[] {
  return ADDRESS_KINDS.flatMap(([field, kind]) => {
    const value = address[field];
    return value === undefined || value === '' ? [] : [{ kind, value }];
  });
}

/** Groupe (vCard 4 `KIND:group` ou Apple `X-ADDRESSBOOKSERVER-KIND:group`) : jamais listé. */
export function isGroup(card: JsCard): boolean {
  if (card.kind === 'group') return true;
  return (card.vCard?.properties ?? []).some(
    (p) =>
      String(p[0]).toLowerCase() === 'x-addressbookserver-kind' &&
      String(p[3]).toLowerCase() === 'group',
  );
}

export function toContactView(card: JsCard): ContactView {
  const given = componentOf(card, 'given');
  const family = componentOf(card, 'surname');
  const full = card.name?.full ?? joinName(given, family);
  const address = first(card.addresses);
  const organization = first(card.organizations)?.[1].name;
  const note = first(card.notes)?.[1].note;
  const view: ContactView = {
    id: card.id,
    addressBookId: first(card.addressBookIds)?.[0] ?? '',
    name: {
      ...(given === undefined ? {} : { given }),
      ...(family === undefined ? {} : { family }),
      full,
    },
    emails: Object.values(card.emails ?? {}).flatMap((e) =>
      e.address === undefined ? [] : [{ type: emailType(e.contexts), value: e.address }],
    ),
    phones: Object.values(card.phones ?? {}).flatMap((p) =>
      p.number === undefined ? [] : [{ type: phoneType(p), value: p.number }],
    ),
  };
  if (address !== undefined) {
    const parsed = addressOf(address[1].components);
    if (Object.keys(parsed).length > 0) view.address = parsed;
  }
  if (organization !== undefined && organization !== '') view.organization = organization;
  if (note !== undefined && note !== '') view.note = note;
  return view;
}

/** Texte comparable : minuscules, sans accents. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Chaque mot de la recherche apparaît dans le nom, un e-mail, un numéro ou l'organisation. */
export function matches(view: ContactView, query: string): boolean {
  const haystack = fold(
    [
      view.name.full,
      view.name.given ?? '',
      view.name.family ?? '',
      view.organization ?? '',
      ...view.emails.map((e) => e.value),
      ...view.phones.map((p) => p.value),
    ].join('\n'),
  );
  return fold(query)
    .split(/\s+/)
    .filter((w) => w !== '')
    .every((word) => haystack.includes(word));
}

/** Tri par nom complet selon la langue (Intl.Collator), puis par identifiant. */
export function sortContacts(views: ContactView[], locale: string): ContactView[] {
  const collator = new Intl.Collator(locale);
  return [...views].sort(
    (a, b) =>
      collator.compare(a.name.full, b.name.full) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** Création : carte JSContact (N par les composants, FN par `full`). */
export function toJsCard(input: ContactInput): Record<string, unknown> {
  const { given, family } = input.name;
  const components = [
    ...(given === undefined || given === '' ? [] : [{ kind: 'given', value: given }]),
    ...(family === undefined || family === '' ? [] : [{ kind: 'surname', value: family }]),
  ];
  const full =
    input.name.full !== undefined && input.name.full !== ''
      ? input.name.full
      : joinName(given, family);
  const card: Record<string, unknown> = {
    '@type': 'Card',
    version: '1.0',
    kind: 'individual',
    name: { full, components, isOrdered: true },
  };
  if (input.emails.length > 0) {
    card.emails = Object.fromEntries(
      input.emails.map((e, i) => [
        `e${String(i + 1)}`,
        withoutNull({ address: e.value, contexts: emailContexts(e.type) }),
      ]),
    );
  }
  if (input.phones.length > 0) {
    card.phones = Object.fromEntries(
      input.phones.map((p, i) => [
        `p${String(i + 1)}`,
        withoutNull({ number: p.value, ...phoneShape(p.type) }),
      ]),
    );
  }
  if (input.address != null) {
    const components = addressComponents(input.address);
    if (components.length > 0) card.addresses = { a1: { components } };
  }
  if (input.organization != null && input.organization !== '') {
    card.organizations = { o1: { name: input.organization } };
  }
  if (input.note != null && input.note !== '') card.notes = { n1: { note: input.note } };
  return card;
}

/** Clé de chemin JMAP (JSON Pointer, RFC 6901). */
const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** Clé libre `<prefix><n>` dans une table. */
function freshKey(map: Record<string, unknown> | undefined, prefix: string, from: number): string {
  let n = from;
  while (map?.[`${prefix}${String(n)}`] !== undefined) n += 1;
  return `${prefix}${String(n)}`;
}

/**
 * Correctif JMAP limité aux champs modifiés : photo, anniversaire, `X-*` et composants de nom non
 * exposés ne sont jamais réécrits (D-58).
 */
/**
 * JMAP refuse un chemin sous une propriété absente (`phones/p1` sans `phones`) : la propriété est
 * alors écrite entière, avec les seules entrées du correctif.
 */
function wholeWhenMissing(
  patch: Record<string, unknown>,
  property: string,
  current: unknown,
): void {
  if (current !== undefined) return;
  const prefix = `${property}/`;
  const whole: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(patch)) {
    if (!path.startsWith(prefix)) continue;
    Reflect.deleteProperty(patch, path);
    if (value !== null) whole[path.slice(prefix.length)] = value;
  }
  if (Object.keys(whole).length > 0) patch[property] = whole;
}

export function cardPatch(card: JsCard, changes: ContactChanges): Record<string, unknown> {
  const view = toContactView(card);
  const patch: Record<string, unknown> = {};

  if (changes.name !== undefined) {
    const given = changes.name.given ?? view.name.given;
    const family = changes.name.family ?? view.name.family;
    const components = [...(card.name?.components ?? [])];
    let changed = false;
    for (const [kind, value] of [
      ['given', given],
      ['surname', family],
    ] as const) {
      const index = components.findIndex((c) => c.kind === kind);
      const current = index === -1 ? undefined : components[index]?.value;
      const next = value === '' ? undefined : value;
      if (current === next) continue;
      changed = true;
      if (next === undefined) components.splice(index, 1);
      else if (index === -1) components.push({ kind, value: next });
      else components[index] = { ...components[index], kind, value: next };
    }
    if (changed) patch['name/components'] = components;
    const full =
      changes.name.full !== undefined && changes.name.full !== ''
        ? changes.name.full
        : changed
          ? joinName(given, family)
          : view.name.full;
    if (full !== view.name.full) patch['name/full'] = full;
  }

  if (changes.emails !== undefined) {
    const entries = Object.entries(card.emails ?? {});
    changes.emails.forEach((email, i) => {
      const existing = entries[i];
      if (existing === undefined) {
        patch[`emails/${freshKey(card.emails, 'e', i + 1)}`] = withoutNull({
          address: email.value,
          contexts: emailContexts(email.type),
        });
        return;
      }
      const [key, value] = existing;
      if (value.address !== email.value) patch[`emails/${pointer(key)}/address`] = email.value;
      if (emailType(value.contexts) !== email.type) {
        patch[`emails/${pointer(key)}/contexts`] = emailContexts(email.type);
      }
    });
    for (const [key] of entries.slice(changes.emails.length))
      patch[`emails/${pointer(key)}`] = null;
  }

  if (changes.phones !== undefined) {
    const entries = Object.entries(card.phones ?? {});
    changes.phones.forEach((phone, i) => {
      const existing = entries[i];
      if (existing === undefined) {
        patch[`phones/${freshKey(card.phones, 'p', i + 1)}`] = withoutNull({
          number: phone.value,
          ...phoneShape(phone.type),
        });
        return;
      }
      const [key, value] = existing;
      if (value.number !== phone.value) patch[`phones/${pointer(key)}/number`] = phone.value;
      if (phoneType(value) !== phone.type) {
        const shape = phoneShape(phone.type);
        patch[`phones/${pointer(key)}/contexts`] = shape.contexts;
        patch[`phones/${pointer(key)}/features`] = shape.features;
      }
    });
    for (const [key] of entries.slice(changes.phones.length))
      patch[`phones/${pointer(key)}`] = null;
  }
  wholeWhenMissing(patch, 'name', card.name);
  wholeWhenMissing(patch, 'emails', card.emails);
  wholeWhenMissing(patch, 'phones', card.phones);

  if (changes.address !== undefined) {
    const existing = first(card.addresses);
    const next = changes.address === null ? [] : addressComponents(changes.address);
    const current = addressComponents(view.address ?? {});
    if (JSON.stringify(next) !== JSON.stringify(current)) {
      if (existing === undefined) {
        if (next.length > 0) patch.addresses = { a1: { components: next } };
      } else if (next.length === 0) {
        patch[`addresses/${pointer(existing[0])}`] = null;
      } else {
        // Les composants non exposés (appartement, boîte postale…) sont gardés en tête.
        const managed = new Set<string>(ADDRESS_KINDS.map(([, kind]) => kind));
        const kept = (existing[1].components ?? []).filter((c) => !managed.has(c.kind));
        patch[`addresses/${pointer(existing[0])}/components`] = [...kept, ...next];
      }
    }
  }

  for (const [field, table, prop, prefix] of [
    ['organization', 'organizations', 'name', 'o'],
    ['note', 'notes', 'note', 'n'],
  ] as const) {
    const value = changes[field];
    if (value === undefined) continue;
    const next = value === '' ? null : value;
    if (next === (view[field] ?? null)) continue;
    const existing = first(card[table]);
    if (existing === undefined) {
      if (next !== null) patch[table] = { [`${prefix}1`]: { [prop]: next } };
    } else {
      patch[`${table}/${pointer(existing[0])}${next === null ? '' : `/${prop}`}`] = next;
    }
  }
  return patch;
}
