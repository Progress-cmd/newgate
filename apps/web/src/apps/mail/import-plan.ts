// Où ranger les messages d'un fichier importé (D-106) : libellés de Gmail, dossiers de NewGate, état lu ou suivi.
import type { Mailbox } from '../../lib/api.ts';
import { describeMessage, MAX_HEADER_BYTES, type MessageFacts, readMbox } from '../../lib/mbox.ts';

type Role = NonNullable<Mailbox['role']>;

/** Libellés distincts au plus : le serveur n'accepte de toute façon pas plus de dossiers. */
export const MAX_SOURCES = 250;

export class TooManyLabelsError extends Error {
  override readonly name = 'TooManyLabelsError';
}

/** Un libellé du fichier, ou le fichier entier s'il n'en porte pas. */
export interface Source {
  key: string;
  label: string;
  role: Role | null;
  count: number;
}

export interface Scan {
  sources: Source[];
  /** Messages à ranger, chacun compté une fois. */
  messages: number;
  /** Messages plus gros que la limite ; comptés aussi dans leurs libellés, pas dans `messages`. */
  tooLarge: number;
  /** Messages supprimés de Thunderbird, encore dans le fichier. */
  deleted: number;
  /** Libellés pris pour un état de Gmail, donc sans dossier. */
  ignored: string[];
}

/** Dossier d'arrivée : un dossier existant, ou un chemin à créer. */
export type Destination = { box: string } | { create: string[] };
/** Par source ; absente : pas importée. */
export type Plan = ReadonlyMap<string, Destination>;

const plain = (label: string) => label.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

/** Noms des dossiers standards chez Gmail, Outlook et Thunderbird, en français et en anglais. */
const ROLE_NAMES: Record<Role, readonly string[]> = {
  inbox: ['inbox', 'boite de reception', 'courrier entrant'],
  sent: ['sent', 'sent mail', 'sent items', 'messages envoyes', 'elements envoyes', 'envoyes'],
  drafts: ['drafts', 'draft', 'brouillons'],
  junk: ['spam', 'junk', 'junk email', 'junk e-mail', 'courrier indesirable', 'indesirables'],
  trash: ['trash', 'bin', 'corbeille', 'deleted items', 'elements supprimes'],
  archive: ['archive', 'archives', 'all mail', 'tous les messages'],
};
const roleOf = (label: string): Role | null =>
  (Object.keys(ROLE_NAMES) as Role[]).find((role) => ROLE_NAMES[role].includes(plain(label))) ??
  null;

const UNREAD = ['unread', 'non lu', 'non lus'];
const FLAGGED = ['starred', 'favoris', 'suivi', 'suivis', 'messages suivis'];
/** Libellés de Gmail qui disent un état ou une catégorie, pas un classement. */
const STATES = [
  ...UNREAD,
  ...FLAGGED,
  'opened',
  'ouvert',
  'ouverts',
  'important',
  'importants',
  'archived',
  'archives',
  'messages archives',
];
export const isState = (label: string) => {
  const name = plain(label);
  return STATES.includes(name) || /^categor(y|ie)\b/.test(name);
};

const sourceOf = (label: string): Omit<Source, 'count'> => {
  const role = roleOf(label);
  return { key: role === null ? `label:${label}` : `role:${role}`, label, role };
};

/** Nom du fichier sans extension ; Takeout et Thunderbird y mettent celui du dossier. */
const nameOfFile = (name: string) => name.replace(/\.(mbox|mbx|txt)$/i, '') || name;

/**
 * Sources d'un message. La Corbeille et les Indésirables le prennent en entier : ses autres libellés le
 * feraient revenir, et ces dossiers se vident tout seuls.
 */
export function sourcesOf(facts: MessageFacts, fileName: string): Omit<Source, 'count'>[] {
  if (facts.labels === null) return [sourceOf(nameOfFile(fileName))];
  const found = new Map<string, Omit<Source, 'count'>>();
  for (const label of facts.labels) {
    if (isState(label)) continue;
    const source = sourceOf(label);
    if (!found.has(source.key)) found.set(source.key, source);
  }
  const all = [...found.values()];
  const purged =
    all.find(({ role }) => role === 'trash') ?? all.find(({ role }) => role === 'junk');
  if (purged !== undefined) return [purged];
  return all.length > 0 ? all : [{ key: 'role:archive', label: '', role: 'archive' }];
}

export function stateOf(facts: MessageFacts) {
  const labels = facts.labels?.map(plain) ?? [];
  return {
    // Sans indication, un ancien message est tenu pour lu.
    seen: facts.mozilla?.seen ?? !labels.some((label) => UNREAD.includes(label)),
    flagged: facts.mozilla?.flagged ?? labels.some((label) => FLAGGED.includes(label)),
    answered: facts.mozilla?.answered ?? false,
  };
}

const ROLE_ORDER: readonly (Role | null)[] = [
  'inbox',
  'sent',
  'drafts',
  'archive',
  null,
  'junk',
  'trash',
];

/** Première lecture du fichier : ce qu'il contient, sans rien envoyer. */
export async function scanFile(
  file: File,
  opts: {
    maxBytes: number;
    signal: AbortSignal;
    /** Part du fichier déjà lue, de 0 à 1. */
    onProgress: (part: number) => void;
  },
): Promise<Scan> {
  const sources = new Map<string, Source>();
  let messages = 0;
  let tooLarge = 0;
  let deleted = 0;
  const ignored = new Set<string>();
  // Les en-têtes suffisent ; la taille entière est comptée quand même.
  const entries = readMbox(file, {
    maxBytes: MAX_HEADER_BYTES,
    signal: opts.signal,
    onRead: (read) => {
      opts.onProgress(read / Math.max(1, file.size));
    },
  });
  for await (const entry of entries) {
    const facts = describeMessage(entry);
    if (entry.size === 0) continue;
    if (facts.mozilla?.expunged === true) {
      deleted += 1;
      continue;
    }
    if (entry.size > opts.maxBytes) tooLarge += 1;
    else messages += 1;
    for (const label of facts.labels ?? []) {
      if (ignored.size < MAX_SOURCES && isState(label)) ignored.add(label);
    }
    for (const source of sourcesOf(facts, file.name)) {
      const known = sources.get(source.key);
      if (known !== undefined) known.count += 1;
      else if (sources.size === MAX_SOURCES) throw new TooManyLabelsError();
      else sources.set(source.key, { ...source, count: 1 });
    }
  }
  const order = new Intl.Collator();
  return {
    messages,
    tooLarge,
    deleted,
    ignored: [...ignored].sort(order.compare),
    sources: [...sources.values()].sort(
      (a, b) =>
        ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role) || order.compare(a.label, b.label),
    ),
  };
}

const MAX_DEPTH = 10;
const bytes = (text: string) => new TextEncoder().encode(text).length;

/** Libellé en chemin de dossiers acceptable par le serveur. */
export function pathOf(label: string): string[] {
  const parts = label
    .split('/')
    .map((part) => {
      let name = part
        .slice(0, 1000)
        .replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '')
        // Refusée par le serveur.
        .replaceAll('\\', '-')
        .normalize('NFC')
        .trim();
      // Par caractère entier : jamais un demi-emoji.
      while (name.length > 100 || bytes(name) > 255) name = name.replace(/.$/su, '');
      return name.trim();
    })
    .filter((part) => part !== '');
  return parts.length === 0 ? ['Import'] : parts.slice(0, MAX_DEPTH);
}

/**
 * Dossier de ce nom dans un autre. À la racine, un nom de dossier standard désigne ce dossier, dans toutes les
 * langues : « Inbox/Clients » va sous la boîte de réception.
 */
export function childOf(
  boxes: readonly Mailbox[],
  parent: string | null,
  name: string,
): Mailbox | undefined {
  const role = parent === null ? roleOf(name) : null;
  const same = (text: string) => text.normalize('NFC').toLowerCase();
  return (
    (role === null ? undefined : boxes.find((box) => box.role === role)) ??
    boxes.find((box) => box.parentId === parent && same(box.name) === same(name))
  );
}

/** Arrivée proposée : le dossier standard, celui du même chemin, sinon un dossier à créer. */
export function proposed(source: Source, boxes: readonly Mailbox[]): Destination {
  if (source.role !== null) {
    const own = boxes.find((box) => box.role === source.role);
    if (own !== undefined) return { box: own.id };
  }
  const path = pathOf(source.label);
  let parent: Mailbox | undefined;
  for (const name of path) {
    parent = childOf(boxes, parent?.id ?? null, name);
    if (parent === undefined) return { create: path };
  }
  return parent === undefined ? { create: path } : { box: parent.id };
}

/** Spam et corbeille ne sont importés que si on le demande. */
export function firstPlan(scan: Scan, boxes: readonly Mailbox[]): Plan {
  return new Map(
    scan.sources
      .filter(({ role }) => role !== 'junk' && role !== 'trash')
      .map((source) => [source.key, proposed(source, boxes)]),
  );
}
