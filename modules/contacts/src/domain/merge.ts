// Doublons et fusion de fiches (D-136). La première fiche est gardée : elle reçoit ce que les autres ont
// de plus, y compris ce que NewGate n'affiche pas. Ce qui ne tient qu'une fois est dit, jamais tu.
import {
  addressOf,
  birthdayOf,
  type ContactView,
  fold,
  freshKeys,
  type JsCard,
  NO_YEAR,
  pointer,
} from './card.ts';

export const DUPLICATE_REASONS = ['email', 'phone', 'name'] as const;
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];
export interface Duplicates {
  reasons: DuplicateReason[];
  /** La fiche la plus complète d'abord. */
  contacts: ContactView[];
}

export const DROPPED_FIELDS = [
  'name',
  'organization',
  'title',
  'birthday',
  'photo',
  // Ce que NewGate n'affiche pas : dit sans le détailler.
  'details',
] as const;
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

interface Phone {
  /** Le numéro, sans sa présentation. */
  exact: string;
  /** « 06 12… » se lit « +33 6 12… » : le 0 de tête remplace l'indicatif du pays. */
  national: boolean;
  international: boolean;
  end: string;
}

function phoneOf(value: string): Phone {
  const text = value.trim().replace(/^tel:/i, '');
  const typed = text.replace(/\D/g, '');
  // « 1-800-FLOWERS », ou un poste : des lettres comptent autant que les chiffres.
  if (typed === '' || /\p{L}/u.test(text)) {
    return { exact: `= ${fold(text)}`, national: false, international: false, end: '' };
  }
  const abroad = text.startsWith('+') || typed.startsWith('00');
  // « +33 (0)6 » : ce 0 ne se compose pas depuis l'étranger.
  const number = abroad ? text.replace(/\(0\)/, '').replace(/\D/g, '').replace(/^00/, '') : typed;
  return {
    exact: `${abroad ? '+' : ''}${number}`,
    national: !abroad && /^0\d{9,}$/.test(number),
    international: abroad && number.length > NATIONAL,
    end: number.slice(-NATIONAL),
  };
}

const samePhone = (x: Phone, y: Phone): boolean =>
  x.exact === y.exact ||
  (((x.national && y.international) || (x.international && y.national)) && x.end === y.end);

const emailOf = (value: string) => value.trim().toLowerCase();

/** Mots du nom comparés quand un numéro est partagé. */
const NAME_WORDS = 10;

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
  // Par mot du nom et fin de numéro : ceux d'un pays, et ceux écrits à l'internationale.
  const national = new Map<string, number>();
  const international = new Map<string, number[]>();
  contacts.forEach((contact, i) => {
    const meet = (key: string, reason: DuplicateReason) => {
      const before = seen.get(key);
      if (before === undefined) seen.set(key, i);
      else if (before !== i) join(before, i, reason);
    };
    for (const { value } of contact.emails) meet(`e ${emailOf(value)}`, 'email');
    const name = wordsOf(contact.name.full);
    if (name.length > 1) meet(`n ${[...name].sort().join(' ')}`, 'name');
    const phones = new Map(
      contact.phones.map(({ value }) => phoneOf(value)).map((p) => [p.exact, p]),
    );
    for (const word of new Set(name.slice(0, NAME_WORDS))) {
      for (const phone of phones.values()) {
        meet(`p ${word} ${phone.exact}`, 'phone');
        const key = `${word} ${phone.end}`;
        if (phone.national) {
          for (const other of international.get(key) ?? []) {
            if (other !== i) join(other, i, 'phone');
          }
          // Tous réunis : un seul suffit pour les suivants.
          if (international.has(key)) international.set(key, [i]);
          if (!national.has(key)) national.set(key, i);
        } else if (phone.international) {
          const other = national.get(key);
          if (other === undefined) {
            const waiting = international.get(key) ?? [];
            waiting.push(i);
            international.set(key, waiting);
          } else if (other !== i) join(other, i, 'phone');
        }
      }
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
      contacts: set.contacts.sort(
        (a, b) => Number(b.name.full !== '') - Number(a.name.full !== '') || weight(b) - weight(a),
      ),
    }))
    .sort((a, b) =>
      collator.compare(a.contacts[0]?.name.full ?? '', b.contacts[0]?.name.full ?? ''),
    );
}

type Entry = Record<string, unknown>;
type Table = Record<string, Entry>;
const sameContent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

type Component = { kind: string; value: string };
const componentsOf = (value: unknown) => (value ?? []) as Component[];
const wordsIn = (components: unknown) =>
  componentsOf(components)
    .filter(({ kind }) => kind !== 'separator')
    .flatMap(({ value }) => wordsOf(value));
const textOf = (components: unknown) =>
  fold(Object.values(addressOf(componentsOf(components))).join('\n'));

/** Même valeur d'un champ ; sans ce champ, même contenu. */
const byField =
  <T>(field: string, read: (value: string) => T, same = (a: T, b: T) => a === b) =>
  (value: Entry) => {
    const wanted = value[field];
    if (typeof wanted !== 'string') return (mine: Entry) => sameContent(mine, value);
    const key = read(wanted);
    return (mine: Entry) => typeof mine[field] === 'string' && same(read(mine[field]), key);
  };
const exactly = (value: Entry) => (mine: Entry) => sameContent(mine, value);
const itself = (value: string) => value;

/** Listes réunies, et ce qui y fait deux fois la même entrée. */
const LISTS: Record<string, (value: Entry) => (mine: Entry) => boolean> = {
  emails: byField('address', emailOf),
  phones: byField('number', phoneOf, samePhone),
  addresses: (value) => {
    const text = textOf(value.components);
    // Une adresse d'une autre forme n'a pas de texte à comparer.
    if (text === '') return exactly(value);
    const words = wordsIn(value.components);
    return (mine) => {
      if (textOf(mine.components) !== text) return false;
      // Un numéro ou un étage que l'écran ne montre pas distingue deux adresses.
      const known = new Set(wordsIn(mine.components));
      return words.every((word) => known.has(word));
    };
  },
  nicknames: byField('name', fold),
  links: byField('uri', itself),
  onlineServices: exactly,
  calendars: byField('uri', itself),
  schedulingAddresses: byField('uri', itself),
  directories: byField('uri', itself),
  cryptoKeys: exactly,
  personalInfo: exactly,
  preferredLanguages: exactly,
};

/** Lus à part, posés par Stalwart, ou propres à une fiche et à son carnet. */
const APART = new Set([
  ...Object.keys(LISTS),
  'id',
  '@type',
  'uid',
  'kind',
  'version',
  'created',
  'updated',
  'prodId',
  'language',
  'members',
  'addressBookIds',
  'vCard',
  'name',
  'notes',
  'keywords',
  'relatedTo',
  'organizations',
  'titles',
  'media',
  'anniversaries',
]);

const nameOf = (card: JsCard) =>
  card.name?.full?.trim() ||
  componentsOf(card.name?.components)
    .map((c) => c.value)
    .join(' ');
const isNamed = ({ name }: Entry) => typeof name === 'string' && name !== '';
const isTitle = (title: Entry) => title.kind !== 'role' && isNamed(title);
const isPhoto = ({ kind }: Entry) => kind === 'photo';
const isBirth = ({ kind }: Entry) => kind === 'birth';

/** Ce qu'une date dit : année, mois et jour, chacun s'il est connu. */
function piecesOf(date: unknown): Partial<Record<'year' | 'month' | 'day', number>> {
  const { utc, year, month, day } = (date ?? {}) as Record<string, unknown>;
  if (typeof utc === 'string') {
    const [y, m, d] = utc.slice(0, 10).split('-').map(Number);
    return { ...(y ? { year: y } : {}), ...(m ? { month: m } : {}), ...(d ? { day: d } : {}) };
  }
  return {
    ...(typeof year === 'number' && year !== NO_YEAR ? { year } : {}),
    ...(typeof month === 'number' ? { month } : {}),
    ...(typeof day === 'number' ? { day } : {}),
  };
}

/** Ce que la fiche gardée ne dit pas de la même entrée : une étiquette, un usage. */
function completed(mine: Entry, value: Entry): Entry {
  const more = Object.entries(value).filter(
    ([key, v]) => mine[key] == null && v != null && !key.startsWith('vCard'),
  );
  return { ...mine, ...Object.fromEntries(more) };
}

export function mergeCards(
  kept: JsCard,
  others: readonly JsCard[],
): { patch: Record<string, unknown>; merged: JsCard; dropped: Dropped[] } {
  const merged: JsCard = structuredClone(kept);
  const patch: Record<string, unknown> = {};
  const table = (property: string) => (merged[property] ?? {}) as Table;
  const put = (property: string, key: string, value: unknown) => {
    if (sameContent(table(property)[key], value)) return;
    merged[property] = { ...table(property), [key]: value };
    // Un chemin sous une propriété absente serait refusé : elle est alors écrite entière.
    if (kept[property] == null) patch[property] = merged[property];
    else patch[`${property}/${pointer(key)}`] = value;
  };
  const whole = (property: string, value: unknown) => {
    merged[property] = value;
    patch[property] = value;
  };

  const dropped: Dropped[] = [];
  const drop = (field: Dropped['field'], value?: string) => {
    if (!dropped.some((d) => d.field === field && d.value === value)) {
      dropped.push({ field, ...(value === undefined ? {} : { value }) });
    }
  };

  const joinName = (other: JsCard) => {
    const theirs = nameOf(other);
    if (theirs === '') return;
    const mine = nameOf(merged);
    if (mine === '') {
      whole('name', other.name);
      return;
    }
    if (fold(mine) !== fold(theirs)) {
      drop('name', theirs);
      return;
    }
    if (componentsOf(merged.name?.components).length === 0) {
      if (componentsOf(other.name?.components).length > 0) {
        whole('name', { ...other.name, full: mine });
      }
      return;
    }
    const known = new Set([...wordsOf(mine), ...wordsIn(merged.name?.components)]);
    if (wordsIn(other.name?.components).some((word) => !known.has(word))) {
      drop(
        'name',
        componentsOf(other.name?.components)
          .map((c) => c.value)
          .join(' '),
      );
    }
  };

  /** Une seule est montrée : celle de la fiche gardée, si elle en a une. Les autres sont dites. */
  const unique = (
    property: string,
    other: JsCard,
    shown: (entry: Entry) => boolean,
    settle: (mine: [string, Entry][], value: Entry, add: () => void) => void,
  ) => {
    const mine = Object.entries(table(property)).filter(([, entry]) => shown(entry));
    const fresh = freshKeys(table(property), property.charAt(0));
    for (const value of Object.values((other[property] ?? {}) as Table)) {
      const add = () => {
        put(property, fresh(1), value);
      };
      if (shown(value) && mine.length > 0) settle(mine, value, add);
      else if (!Object.values(table(property)).some(exactly(value))) add();
    }
  };

  others.forEach((other) => {
    joinName(other);
    unique('organizations', other, isNamed, (mine, value, add) => {
      const named = mine.filter(([, org]) => fold(String(org.name)) === fold(String(value.name)));
      const [first] = named;
      if (first === undefined) drop('organization', String(value.name));
      else if (
        value.units == null ||
        named.some(([, org]) => sameContent(org.units, value.units))
      ) {
        return;
      } else if (first[1].units == null) put('organizations', first[0], completed(first[1], value));
      // Un autre service de la même organisation : gardé à côté.
      else add();
    });
    unique('titles', other, isTitle, (mine, value) => {
      const name = String(value.name);
      if (!mine.some(([, title]) => fold(String(title.name)) === fold(name))) drop('title', name);
    });
    unique('media', other, isPhoto, (mine, value) => {
      const from = ({ blobId, uri }: Entry) => blobId ?? uri;
      if (!mine.some(([, photo]) => from(photo) === from(value))) drop('photo');
    });
    unique('anniversaries', other, isBirth, ([first], value) => {
      if (first === undefined) return;
      const [key, birth] = first;
      const [mine, theirs] = [piecesOf(birth.date), piecesOf(value.date)];
      const kinds = ['year', 'month', 'day'] as const;
      if (
        kinds.some((k) => mine[k] !== undefined && theirs[k] !== undefined && mine[k] !== theirs[k])
      ) {
        const told = birthdayOf({ id: '', anniversaries: { k: value } });
        if (told === undefined) drop('details');
        else drop('birthday', told);
        return;
      }
      const all = { ...theirs, ...mine };
      put('anniversaries', key, {
        ...completed(birth, value),
        date: sameContent(Object.keys(all).sort(), Object.keys(mine).sort())
          ? birth.date
          : { '@type': 'PartialDate', ...all },
      });
    });

    for (const [property, same] of Object.entries(LISTS)) {
      const fresh = freshKeys(table(property), property.charAt(0));
      for (const value of Object.values((other[property] ?? {}) as Table)) {
        const twin = Object.entries(table(property)).find(([, mine]) => same(value)(mine));
        if (twin === undefined) put(property, fresh(1), value);
        else put(property, twin[0], completed(twin[1], value));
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
    for (const [property, value] of Object.entries(other)) {
      if (APART.has(property) || value == null || sameContent(merged[property], value)) continue;
      if (property === 'speakToAs' && merged[property] == null) whole(property, value);
      else drop('details');
    }

    const [noteKey, mine] = Object.entries(merged.notes ?? {})[0] ?? [];
    const lines = (text: string) => `\n${text.replaceAll('\r\n', '\n')}\n`;
    const added = Object.values(other.notes ?? {})
      .map(({ note }) => (note ?? '').trim())
      .filter((note) => note !== '' && !lines(mine?.note ?? '').includes(lines(note)));
    if (added.length > 0) {
      const note = [(mine?.note ?? '').trimEnd(), ...added].filter((n) => n !== '').join('\n\n');
      if (noteKey === undefined || kept.notes == null) put('notes', noteKey ?? 'n1', { note });
      else {
        merged.notes = { ...merged.notes, [noteKey]: { ...mine, note } };
        patch[`notes/${pointer(noteKey)}/note`] = note;
      }
    }
  });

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
    const theirs = new Set<string | undefined>();
    for (const line of other.vCard?.properties ?? []) {
      const name = String(line[0]).toLowerCase();
      // Version du format, sorte de fiche (une personne deviendrait une société), et prononciation d'un nom
      // qui n'est pas gardé.
      if (['version', 'prodid', 'rev', 'uid', 'x-abshowas'].includes(name)) continue;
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
        theirs.add(groupOf(moved));
      }
    }
    for (const group of theirs) used.add(group);
  });
  return lines.length === mine.length ? null : lines;
}
