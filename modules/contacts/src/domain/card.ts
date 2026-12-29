// Contacts : format de l'API NewGate, correspondance avec JSContact (Stalwart, RFC 9553), recherche
// sans accents et correctif minimal (D-58). Le numéro de téléphone est gardé tel que saisi.
import { createHash } from 'node:crypto';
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
    {
      components?: { kind: string; value: string }[];
      contexts?: Record<string, boolean>;
      [k: string]: unknown;
    }
  >;
  nicknames?: Record<string, { name?: string; [k: string]: unknown }>;
  titles?: Record<string, { name?: string; kind?: string; [k: string]: unknown }>;
  links?: Record<string, { uri?: string; kind?: string; [k: string]: unknown }>;
  anniversaries?: Record<
    string,
    { kind?: string; date?: Record<string, unknown>; [k: string]: unknown }
  >;
  media?: Record<string, { kind?: string; blobId?: string; uri?: string; [k: string]: unknown }>;
  organizations?: Record<string, { name?: string; [k: string]: unknown }>;
  notes?: Record<string, { note?: string; [k: string]: unknown }>;
  addressBookIds?: Record<string, boolean>;
  vCard?: { properties?: unknown[][] };
  [key: string]: unknown;
}

export const EMAIL_TYPES = ['home', 'work', 'other'] as const;
export const PHONE_TYPES = ['mobile', 'home', 'work', 'fax', 'other'] as const;
export const ADDRESS_TYPES = ['home', 'work', 'other'] as const;
export type AddressType = (typeof ADDRESS_TYPES)[number];
export type EmailType = (typeof EMAIL_TYPES)[number];
export type PhoneType = (typeof PHONE_TYPES)[number];

export interface Address {
  /** Complément : appartement, bâtiment, étage. */
  extra?: string | undefined;
  street?: string | undefined;
  locality?: string | undefined;
  region?: string | undefined;
  postcode?: string | undefined;
  country?: string | undefined;
}

/** Une des adresses d'une fiche. */
export interface ContactAddress extends Address {
  /** Entrée de la fiche : à renvoyer telle quelle, pour garder ce que l'API ne montre pas. */
  key?: string | undefined;
  type: AddressType;
}

export interface ContactView {
  id: string;
  addressBookId: string;
  name: { given?: string; family?: string; full: string };
  emails: { type: EmailType; value: string }[];
  phones: { type: PhoneType; value: string }[];
  addresses: ContactAddress[];
  /** Surnoms, séparés par une virgule. */
  nickname?: string;
  /** Fonction (« Directrice »). */
  title?: string;
  websites: string[];
  /** `1985-04-12`, ou `--04-12` sans l'année. */
  birthday?: string;
  /** Version de la photo gardée dans la fiche : elle change avec son contenu. */
  photo?: string;
  /** La photo n'est qu'une adresse sur un autre site : jamais chargée (pistage). */
  remotePhoto?: true;
  organization?: string;
  note?: string;
}

/** Composants d'adresse que l'API expose, dans l'ordre d'écriture. */
const ADDRESS_KINDS = [
  ['extra', 'apartment'],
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
    key: z.string().min(1).max(255).optional(),
    type: z.enum(ADDRESS_TYPES),
    extra: line(200).optional(),
    street: line(500).optional(),
    locality: line(200).optional(),
    region: line(200).optional(),
    postcode: line(32).optional(),
    country: line(200).optional(),
  })
  .strict();

const addressesSchema = z.array(addressSchema).max(20);
const websitesSchema = z.array(line(2000).min(1)).max(20);

/** Année d'Apple pour un anniversaire sans année (`X-APPLE-OMIT-YEAR=1604`). */
const NO_YEAR = 1604;

/** `AAAA-MM-JJ` ou `--MM-JJ` si le jour existe (le 29 février sans année existe). */
function parseBirthday(value: string): { year?: number; month: number; day: number } | undefined {
  const match = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) return undefined;
  const year = match[1] === '-' ? undefined : Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year === 0 || month < 1 || month > 12 || day < 1) return undefined;
  const last = new Date(0);
  // `setUTCFullYear` : une année à deux chiffres reste ce qu'elle est.
  last.setUTCFullYear(year ?? 2000, month, 0);
  if (day > last.getUTCDate()) return undefined;
  return { ...(year === undefined ? {} : { year }), month, day };
}

const birthdaySchema = z.string().refine((v) => parseBirthday(v) !== undefined, 'birthday');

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
    addresses: addressesSchema.default([]),
    nickname: line(200).nullable().optional(),
    title: line(200).nullable().optional(),
    websites: websitesSchema.default([]),
    birthday: birthdaySchema.nullable().optional(),
    organization: line(200).nullable().optional(),
    note: text(10_000).nullable().optional(),
  })
  .strict();
export type ContactInput = z.input<typeof contactInput>;

/** Corps de `PATCH /contacts/{id}` : seuls les champs présents changent ; `name` se fusionne. */
export const contactChanges = z
  .object({
    name: nameSchema,
    emails: emailsSchema,
    phones: phonesSchema,
    addresses: addressesSchema,
    nickname: line(200).nullable(),
    title: line(200).nullable(),
    websites: websitesSchema,
    birthday: birthdaySchema.nullable(),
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

const emailContexts = (type: EmailType | AddressType) =>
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

/** Entrées d'une table que la vue montre : les autres ne sont jamais réécrites ni retirées. */
const shownEntries = <T>(
  map: Record<string, T> | null | undefined,
  shown: (value: T) => boolean,
): [string, T][] => Object.entries(map ?? {}).filter(([, value]) => shown(value));

const nicknamesOf = (card: JsCard) => shownEntries(card.nicknames, (n) => (n.name ?? '') !== '');
/** `ROLE` (ce que la personne fait) reste à part : la vue ne montre que `TITLE`. */
const titleOf = (card: JsCard) =>
  shownEntries(card.titles, (t) => t.kind !== 'role' && (t.name ?? '') !== '')[0];
const linksOf = (card: JsCard) =>
  shownEntries(card.links, (l) => l.kind === undefined && (l.uri ?? '') !== '');
const addressesOf = (card: JsCard) =>
  shownEntries(card.addresses, (a) => Object.keys(addressOf(a.components)).length > 0);
const birthOf = (card: JsCard) => shownEntries(card.anniversaries, (a) => a.kind === 'birth')[0];

/** Photo d'une fiche : son entrée, et son contenu s'il est dans la fiche. */
export function photoOf(card: JsCard): { key: string; blobId?: string } | undefined {
  const photo = shownEntries(card.media, (m) => m.kind === 'photo')[0];
  if (photo === undefined) return undefined;
  const [key, { blobId }] = photo;
  return { key, ...(blobId === undefined ? {} : { blobId }) };
}

const splitNicknames = (value: string) =>
  value
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');

const two = (n: number) => String(n).padStart(2, '0');

function birthdayOf(card: JsCard): string | undefined {
  const date = birthOf(card)?.[1].date;
  if (date === undefined) return undefined;
  if (typeof date.utc === 'string') {
    const day = date.utc.slice(0, 10);
    return parseBirthday(day) === undefined ? undefined : day;
  }
  const { year, month, day } = date;
  if (typeof month !== 'number' || typeof day !== 'number') return undefined;
  const start = typeof year === 'number' && year !== NO_YEAR ? String(year).padStart(4, '0') : '-';
  const text = `${start}-${two(month)}-${two(day)}`;
  return parseBirthday(text) === undefined ? undefined : text;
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
    addresses: addressesOf(card).map(([key, a]) => ({
      key,
      type: emailType(a.contexts),
      ...addressOf(a.components),
    })),
    websites: linksOf(card).map(([, l]) => l.uri ?? ''),
  };
  const nicknames = nicknamesOf(card).map(([, n]) => n.name ?? '');
  if (nicknames.length > 0) view.nickname = nicknames.join(', ');
  const title = titleOf(card)?.[1].name;
  if (title !== undefined) view.title = title;
  const birthday = birthdayOf(card);
  if (birthday !== undefined) view.birthday = birthday;
  const photo = photoOf(card);
  if (photo?.blobId !== undefined) {
    view.photo = createHash('sha256').update(photo.blobId).digest('hex').slice(0, 16);
  } else if (photo !== undefined) view.remotePhoto = true;
  if (organization !== undefined && organization !== '') view.organization = organization;
  if (note !== undefined && note !== '') view.note = note;
  return view;
}

/** Texte comparable : minuscules, sans accents. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Chaque mot apparaît dans le nom, le surnom, la fonction, un e-mail, un numéro ou l'organisation. */
export function matches(view: ContactView, query: string): boolean {
  const haystack = fold(
    [
      view.name.full,
      view.name.given ?? '',
      view.name.family ?? '',
      view.nickname ?? '',
      view.title ?? '',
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

const emailEntry = (e: ContactView['emails'][number]) =>
  withoutNull({ address: e.value, contexts: emailContexts(e.type) });
const phoneEntry = (p: ContactView['phones'][number]) =>
  withoutNull({ number: p.value, ...phoneShape(p.type) });
const addressEntry = (a: ContactAddress) =>
  withoutNull({ components: addressComponents(a), contexts: emailContexts(a.type) });
const isFilled = (a: ContactAddress) => addressComponents(a).length > 0;

const partialDate = (birthday: string) => ({
  '@type': 'PartialDate',
  ...parseBirthday(birthday),
});

/** Table JSContact à clés `<prefix>1`, `<prefix>2`… */
const keyed = <T>(prefix: string, values: readonly T[]) =>
  Object.fromEntries(values.map((value, i) => [`${prefix}${String(i + 1)}`, value]));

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
  const lists: Record<string, Record<string, unknown>> = {
    emails: keyed('e', (input.emails ?? []).map(emailEntry)),
    phones: keyed('p', (input.phones ?? []).map(phoneEntry)),
    addresses: keyed('a', (input.addresses ?? []).filter(isFilled).map(addressEntry)),
    nicknames: keyed(
      'n',
      splitNicknames(input.nickname ?? '').map((name) => ({ name })),
    ),
    links: keyed(
      'l',
      (input.websites ?? []).map((uri) => ({ uri })),
    ),
  };
  for (const [property, entries] of Object.entries(lists)) {
    if (Object.keys(entries).length > 0) card[property] = entries;
  }
  if (input.title != null && input.title !== '') {
    card.titles = { t1: { name: input.title, kind: 'title' } };
  }
  if (input.birthday != null) {
    card.anniversaries = { b1: { kind: 'birth', date: partialDate(input.birthday) } };
  }
  if (input.organization != null && input.organization !== '') {
    card.organizations = { o1: { name: input.organization } };
  }
  if (input.note != null && input.note !== '') card.notes = { n1: { note: input.note } };
  return card;
}

/** Clé de chemin JMAP (JSON Pointer, RFC 6901). */
const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** Clés libres `<prefix><n>` d'une table, jamais deux fois la même. */
function freshKeys(map: Record<string, unknown> | undefined, prefix: string) {
  const used = new Set(Object.keys(map ?? {}));
  return (from: number): string => {
    let n = from;
    while (used.has(`${prefix}${String(n)}`)) n += 1;
    const key = `${prefix}${String(n)}`;
    used.add(key);
    return key;
  };
}

/**
 * Associe les lignes voulues aux entrées existantes : d'abord celles de même valeur, puis les autres
 * dans l'ordre. Retirer une ligne ne décale donc pas les étiquettes des suivantes.
 */
function align<T, V>(
  entries: readonly [string, T][],
  next: readonly V[],
  same: (entry: T, value: V) => boolean,
): { pairs: ([string, T] | undefined)[]; gone: string[] } {
  const left = [...entries];
  const pairs = next.map((value) => {
    const index = left.findIndex(([, entry]) => same(entry, value));
    return index === -1 ? undefined : left.splice(index, 1)[0];
  });
  return {
    pairs: pairs.map((pair) => pair ?? left.shift()),
    gone: left.map(([key]) => key),
  };
}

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

/**
 * Correctif JMAP limité aux champs modifiés : photo, `X-*`, étiquettes et composants non exposés ne
 * sont jamais réécrits (D-58).
 */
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
    const { pairs, gone } = align(
      shownEntries(card.emails, (e) => e.address !== undefined),
      changes.emails,
      (entry, email) => entry.address === email.value,
    );
    const fresh = freshKeys(card.emails, 'e');
    changes.emails.forEach((email, i) => {
      const existing = pairs[i];
      if (existing === undefined) {
        patch[`emails/${fresh(i + 1)}`] = emailEntry(email);
        return;
      }
      const [key, value] = existing;
      if (value.address !== email.value) patch[`emails/${pointer(key)}/address`] = email.value;
      if (emailType(value.contexts) !== email.type) {
        patch[`emails/${pointer(key)}/contexts`] = emailContexts(email.type);
      }
    });
    for (const key of gone) patch[`emails/${pointer(key)}`] = null;
  }

  if (changes.phones !== undefined) {
    const { pairs, gone } = align(
      shownEntries(card.phones, (p) => p.number !== undefined),
      changes.phones,
      (entry, phone) => entry.number === phone.value,
    );
    const fresh = freshKeys(card.phones, 'p');
    changes.phones.forEach((phone, i) => {
      const existing = pairs[i];
      if (existing === undefined) {
        patch[`phones/${fresh(i + 1)}`] = phoneEntry(phone);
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
    for (const key of gone) patch[`phones/${pointer(key)}`] = null;
  }

  if (changes.addresses !== undefined) {
    const left = new Map(addressesOf(card));
    const fresh = freshKeys(card.addresses, 'a');
    changes.addresses.filter(isFilled).forEach((address, i) => {
      const existing = address.key === undefined ? undefined : left.get(address.key);
      if (address.key === undefined || existing === undefined) {
        patch[`addresses/${fresh(i + 1)}`] = addressEntry(address);
        return;
      }
      left.delete(address.key);
      const path = `addresses/${pointer(address.key)}`;
      if (emailType(existing.contexts) !== address.type) {
        patch[`${path}/contexts`] = emailContexts(address.type);
      }
      const next = addressComponents(address);
      if (
        JSON.stringify(next) !== JSON.stringify(addressComponents(addressOf(existing.components)))
      ) {
        // Les composants non exposés (boîte postale…) sont gardés en tête.
        const managed = new Set<string>(ADDRESS_KINDS.map(([, kind]) => kind));
        const kept = (existing.components ?? []).filter((c) => !managed.has(c.kind));
        patch[`${path}/components`] = [...kept, ...next];
      }
    });
    for (const key of left.keys()) patch[`addresses/${pointer(key)}`] = null;
  }

  for (const { table, prefix, property, entries, next } of [
    {
      table: 'nicknames',
      prefix: 'n',
      property: 'name',
      entries: nicknamesOf(card),
      next: changes.nickname === undefined ? undefined : splitNicknames(changes.nickname ?? ''),
    },
    {
      table: 'links',
      prefix: 'l',
      property: 'uri',
      entries: linksOf(card),
      next: changes.websites,
    },
  ] as const) {
    if (next === undefined) continue;
    const { pairs, gone } = align<Record<string, unknown>, string>(
      entries,
      next,
      (entry, value) => entry[property] === value,
    );
    const fresh = freshKeys(card[table], prefix);
    next.forEach((value, i) => {
      const existing = pairs[i];
      if (existing === undefined) patch[`${table}/${fresh(i + 1)}`] = { [property]: value };
      else if (existing[1][property] !== value) {
        patch[`${table}/${pointer(existing[0])}/${property}`] = value;
      }
    });
    for (const key of gone) patch[`${table}/${pointer(key)}`] = null;
  }

  if (changes.title !== undefined && (changes.title ?? '') !== (view.title ?? '')) {
    const existing = titleOf(card);
    const next = changes.title ?? '';
    if (existing === undefined) {
      patch[`titles/${freshKeys(card.titles, 't')(1)}`] = { name: next, kind: 'title' };
    } else if (next === '') patch[`titles/${pointer(existing[0])}`] = null;
    else patch[`titles/${pointer(existing[0])}/name`] = next;
  }

  if (changes.birthday !== undefined && changes.birthday !== (view.birthday ?? null)) {
    const existing = birthOf(card);
    const entry = (birthday: string) => ({ kind: 'birth', date: partialDate(birthday) });
    const fresh = freshKeys(card.anniversaries, 'b');
    if (existing === undefined) {
      if (changes.birthday !== null) {
        patch[`anniversaries/${fresh(1)}`] = entry(changes.birthday);
      }
    } else {
      const path = `anniversaries/${pointer(existing[0])}`;
      const apple = existing[1].date?.year === NO_YEAR;
      if (changes.birthday === null) patch[path] = null;
      else if (!apple) patch[`${path}/date`] = partialDate(changes.birthday);
      else if (changes.birthday.startsWith('--')) {
        patch[`${path}/date`] = { ...partialDate(changes.birthday), year: NO_YEAR };
      } else {
        // `X-APPLE-OMIT-YEAR` tient à l'entrée : elle est remplacée entière.
        patch[path] = null;
        patch[`anniversaries/${fresh(1)}`] = entry(changes.birthday);
      }
    }
  }

  for (const table of [
    'name',
    'emails',
    'phones',
    'addresses',
    'nicknames',
    'links',
    'titles',
    'anniversaries',
  ] as const) {
    wholeWhenMissing(patch, table, card[table]);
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

/** Remplace ou retire la photo. L'entrée est neuve : le type de l'ancienne image ne reste pas. */
export function photoPatch(
  card: JsCard,
  photo: { blobId: string; mediaType: string } | null,
): Record<string, unknown> {
  const current = photoOf(card);
  if (photo === null && current === undefined) return {};
  const media: Record<string, unknown> = { ...card.media };
  const key = freshKeys(card.media, 'm')(1);
  if (current !== undefined) Reflect.deleteProperty(media, current.key);
  if (photo !== null) media[key] = { kind: 'photo', ...photo };
  return { media: Object.keys(media).length === 0 ? null : media };
}
