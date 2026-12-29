// Doublons et fusion de fiches (D-136). La première fiche est gardée : elle reçoit ce que les autres ont
// de plus, y compris ce que NewGate n'affiche pas. Ce qui ne tient qu'une fois est dit, jamais tu.
import {
  addressOf,
  birthdayOf,
  birthOf,
  type ContactView,
  fold,
  freshKeys,
  type JsCard,
  partialDate,
  photoOf,
  pointer,
  titleOf,
} from './card.ts';

export const DUPLICATE_REASONS = ['email', 'phone', 'name'] as const;
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];
export interface Duplicates {
  reasons: DuplicateReason[];
  /** La fiche la plus complète d'abord. */
  contacts: ContactView[];
}

export const DROPPED_FIELDS = ['name', 'organization', 'title', 'birthday', 'photo'] as const;
export interface Dropped {
  field: (typeof DROPPED_FIELDS)[number];
  value?: string;
}

const wordsOf = (name: string) =>
  fold(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');

/** Chiffres comparés entre un numéro national et le même écrit à l'internationale. */
const NATIONAL = 9;

function phoneOf(value: string) {
  const digits = value.replace(/\D/g, '');
  const international = value.trim().startsWith('+') || digits.startsWith('00');
  const number = international ? digits.replace(/^00/, '') : digits;
  return {
    number,
    // « 06 12… » se lit « +33 6 12… » : le 0 de tête remplace l'indicatif du pays.
    national: !international && /^0\d{9,}$/.test(number),
    international: international && number.length > NATIONAL,
    end: number.slice(-NATIONAL),
  };
}

function samePhone(a: string, b: string): boolean {
  const [x, y] = [phoneOf(a), phoneOf(b)];
  if (x.number === '' || y.number === '') return a.trim() === b.trim();
  if (x.international === y.international) return x.number === y.number;
  return (x.national || y.national) && x.end === y.end;
}

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Ce que porte une fiche : la plus remplie est proposée comme celle à garder. */
const weight = (c: ContactView) =>
  c.emails.length +
  c.phones.length +
  c.addresses.length +
  c.websites.length +
  [c.birthday, c.organization, c.title, c.nickname, c.note, c.photo].filter((v) => v !== undefined)
    .length;

/**
 * Fiches qui semblent être la même personne : une adresse e-mail en commun, le même nom (deux mots au
 * moins), ou le même numéro et un mot du nom (un fixe se partage dans une famille).
 */
export function duplicatesOf(contacts: readonly ContactView[], locale: string): Duplicates[] {
  const parent = contacts.map((_, i) => i);
  const root = (i: number): number => {
    let at = i;
    while (parent[at] !== at) {
      parent[at] = parent[parent[at] ?? at] ?? at;
      at = parent[at] ?? at;
    }
    return at;
  };
  const links: [number, DuplicateReason][] = [];
  const join = (a: number, b: number, reason: DuplicateReason) => {
    parent[root(b)] = root(a);
    links.push([a, reason]);
  };
  const seen = new Map<string, number>();
  const words = contacts.map((c) => wordsOf(c.name.full));
  const phones = new Map<string, { at: number; value: string }[]>();
  contacts.forEach((contact, i) => {
    const meet = (key: string, reason: DuplicateReason) => {
      const before = seen.get(key);
      if (before === undefined) seen.set(key, i);
      else if (before !== i) join(before, i, reason);
    };
    for (const { value } of contact.emails) meet(`e ${value.trim().toLowerCase()}`, 'email');
    const name = words[i] ?? [];
    if (name.length > 1) meet(`n ${[...name].sort().join(' ')}`, 'name');
    for (const { value } of contact.phones) {
      const { end } = phoneOf(value);
      if (end === '') continue;
      const others = phones.get(end) ?? [];
      for (const other of others) {
        if (other.at === i || !samePhone(other.value, value)) continue;
        if (words[other.at]?.some((word) => name.includes(word)) === true) {
          join(other.at, i, 'phone');
        }
      }
      phones.set(end, [...others, { at: i, value }]);
    }
  });

  const sets = new Map<number, { reasons: Set<DuplicateReason>; contacts: ContactView[] }>();
  contacts.forEach((contact, i) => {
    const at = root(i);
    const set = sets.get(at) ?? { reasons: new Set(), contacts: [] };
    set.contacts.push(contact);
    sets.set(at, set);
  });
  for (const [at, reason] of links) sets.get(root(at))?.reasons.add(reason);
  const collator = new Intl.Collator(locale);
  return [...sets.values()]
    .filter((set) => set.contacts.length > 1)
    .map((set) => ({
      reasons: DUPLICATE_REASONS.filter((reason) => set.reasons.has(reason)),
      contacts: set.contacts.sort((a, b) => weight(b) - weight(a)),
    }))
    .sort((a, b) =>
      collator.compare(a.contacts[0]?.name.full ?? '', b.contacts[0]?.name.full ?? ''),
    );
}

type Entry = Record<string, unknown>;
const sameContent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sameField =
  (field: string, same: (a: string, b: string) => boolean = (a, b) => a === b) =>
  (a: Entry, b: Entry) =>
    typeof a[field] === 'string' && typeof b[field] === 'string'
      ? same(a[field], b[field])
      : sameContent(a, b);

const textOf = (components: unknown) =>
  fold(
    Object.values(addressOf(components as { kind: string; value: string }[] | undefined)).join(
      '\n',
    ),
  );

const isNamed = ({ name }: Entry) => typeof name === 'string' && name !== '';

/** Listes réunies, et ce qui y fait deux fois la même entrée. */
const LISTS: Record<string, (a: Entry, b: Entry) => boolean> = {
  emails: sameField('address', sameEmail),
  phones: sameField('number', samePhone),
  addresses: (a, b) => {
    const text = textOf(a.components);
    // Une adresse d'une autre forme n'a pas de texte à comparer.
    return text === '' ? sameContent(a, b) : text === textOf(b.components);
  },
  nicknames: sameField('name', (a, b) => fold(a) === fold(b)),
  links: sameField('uri'),
  onlineServices: sameContent,
  calendars: sameField('uri'),
  schedulingAddresses: sameField('uri'),
  directories: sameField('uri'),
  cryptoKeys: sameContent,
  personalInfo: sameContent,
  preferredLanguages: sameContent,
  // Une seule de celles que la fiche montre ; les autres (mariage, rôle, logo) s'ajoutent.
  anniversaries: (a, b) => (a.kind === 'birth' && b.kind === 'birth') || sameContent(a, b),
  titles: (a, b) => (a.kind !== 'role' && b.kind !== 'role') || sameContent(a, b),
  media: (a, b) => (a.kind === 'photo' && b.kind === 'photo') || sameContent(a, b),
  organizations: (a, b) => (isNamed(a) && isNamed(b)) || sameContent(a, b),
};

export function mergeCards(
  kept: JsCard,
  others: readonly JsCard[],
): { patch: Record<string, unknown>; merged: JsCard; dropped: Dropped[] } {
  const merged: JsCard = structuredClone(kept);
  const patch: Record<string, unknown> = {};
  const table = (property: string) => (merged[property] ?? {}) as Record<string, unknown>;
  const put = (property: string, key: string, value: unknown) => {
    merged[property] = { ...table(property), [key]: value };
    // Un chemin sous une propriété absente serait refusé : elle est alors écrite entière.
    if (kept[property] == null) patch[property] = merged[property];
    else patch[`${property}/${pointer(key)}`] = value;
  };

  const dropped: Dropped[] = [];
  const drop = (field: Dropped['field'], value?: string) => {
    if (!dropped.some((d) => d.field === field && d.value === value)) {
      dropped.push({ field, ...(value === undefined ? {} : { value }) });
    }
  };
  const single = (
    field: Dropped['field'],
    current: string | undefined,
    other: string | undefined,
  ) => {
    if (current === undefined || current === '' || other === undefined || other === '') return;
    if (fold(current) !== fold(other)) drop(field, other);
  };
  const orgOf = (card: JsCard) => Object.values(card.organizations ?? {}).find(isNamed)?.name;

  for (const other of others) {
    single('name', kept.name?.full, other.name?.full);
    single('organization', orgOf(merged), orgOf(other));
    single('title', titleOf(merged)?.[1].name, titleOf(other)?.[1].name);
    if (photoOf(merged) !== undefined && photoOf(other) !== undefined) {
      if (photoOf(merged)?.blobId !== photoOf(other)?.blobId) drop('photo');
    }
    const [born, otherBorn] = [birthdayOf(merged), birthdayOf(other)];
    const [entry] = birthOf(merged) ?? [];
    if (born !== undefined && otherBorn !== undefined && entry !== undefined) {
      if (born.slice(-5) !== otherBorn.slice(-5)) drop('birthday', otherBorn);
      else if (born.startsWith('--') && !otherBorn.startsWith('--')) {
        put('anniversaries', entry, {
          ...merged.anniversaries?.[entry],
          date: partialDate(otherBorn),
        });
      } else if (!otherBorn.startsWith('--') && born !== otherBorn) drop('birthday', otherBorn);
    }

    for (const [property, same] of Object.entries(LISTS)) {
      const fresh = freshKeys(table(property), property.charAt(0));
      for (const value of Object.values((other[property] ?? {}) as Record<string, Entry>)) {
        if (Object.values(table(property)).some((mine) => same(mine as Entry, value))) continue;
        put(property, fresh(1), value);
      }
    }
    // Tables dont la clé est le contenu.
    for (const property of ['keywords', 'relatedTo']) {
      for (const [key, value] of Object.entries(
        (other[property] ?? {}) as Record<string, unknown>,
      )) {
        if (!(key in table(property))) put(property, key, value);
      }
    }

    const [noteKey, mine] = Object.entries(merged.notes ?? {})[0] ?? [];
    const added = Object.values(other.notes ?? {})
      .map(({ note }) => (note ?? '').trim())
      .filter((note) => note !== '' && !(mine?.note ?? '').includes(note));
    if (added.length > 0) {
      const note = [(mine?.note ?? '').trimEnd(), ...added].filter((n) => n !== '').join('\n\n');
      if (noteKey === undefined || kept.notes == null) put('notes', noteKey ?? 'n1', { note });
      else {
        merged.notes = { ...merged.notes, [noteKey]: { ...mine, note } };
        patch[`notes/${pointer(noteKey)}/note`] = note;
      }
    }
  }

  const extra = hiddenLines(kept, others);
  if (extra !== null) {
    merged.vCard = { ...kept.vCard, properties: extra };
    if (kept.vCard == null) patch.vCard = { properties: extra };
    else patch['vCard/properties'] = extra;
  }
  return { patch, merged, dropped };
}

/** Lignes `X-…` des fiches, qu'aucun champ ne montre ; `null` si les autres n'apportent rien. */
function hiddenLines(kept: JsCard, others: readonly JsCard[]): unknown[][] | null {
  const mine = kept.vCard?.properties ?? [];
  const lines = [...mine];
  const groupOf = (line: unknown[]) => (line[1] as { group?: string } | undefined)?.group;
  const used = new Set(mine.map(groupOf));
  others.forEach((other, i) => {
    for (const line of other.vCard?.properties ?? []) {
      const name = String(line[0]).toLowerCase();
      // Version du format, sorte de fiche, et prononciation d'un nom qui n'est pas gardé.
      if (['version', 'prodid', 'rev', 'uid'].includes(name)) continue;
      if (name.startsWith('x-phonetic-') || name.startsWith('x-addressbookserver-')) continue;
      const group = groupOf(line);
      // « item1 » relie des lignes d'une même fiche : pas celles d'une autre.
      const moved =
        group !== undefined && used.has(group)
          ? [
              line[0],
              { ...(line[1] as object), group: `${group}-${String(i + 2)}` },
              ...line.slice(2),
            ]
          : line;
      if (!lines.some((one) => sameContent(one, moved) || sameContent(one, line))) {
        lines.push(moved);
      }
    }
  });
  return lines.length === mine.length ? null : lines;
}
