// Ce qui sortira d'une archive ZIP, décidé d'après sa seule table des matières (D-113). Pur : sans I/O.
// Rien ici n'est cru sur parole : les tailles annoncées servent à refuser tôt, et sont recomptées à la lecture.
import { ArchiveTooLargeError } from './errors.ts';
import { createSuffixer, InvalidNameError, normalizeName } from './names.ts';

/** Une ligne de la table des matières. */
export interface ListedEntry {
  path: string;
  /** `other` : lien symbolique, périphérique, tube. */
  kind: 'folder' | 'file' | 'other';
  /** Taille annoncée, une fois décompressé. */
  sizeBytes: number;
  compressedBytes: number;
  /** Position de l'en-tête local dans l'archive. */
  offset: number;
  /** Faux : méthode de compression ou de chiffrement que l'on ne sait pas lire. */
  supported: boolean;
}

export type SkipReason = 'link' | 'method' | 'too-large' | 'name' | 'depth';

export interface PlannedFolder {
  /** Relatif au nouveau dossier, séparé par `/`. */
  path: string;
  name: string;
  key: string;
  /** Chemin du dossier qui le contient ; nul : le nouveau dossier. */
  parent: string | null;
}

export interface PlannedFile extends PlannedFolder {
  /** Rang dans la table des matières. */
  entry: number;
  sizeBytes: number;
}

export interface ExtractionPlan {
  /** Chaque dossier avant ceux qu'il contient. */
  folders: PlannedFolder[];
  files: PlannedFile[];
  skipped: { path: string; reason: SkipReason }[];
  totalBytes: number;
}

export interface ExtractionLimits {
  /** Dossiers et fichiers créés, et lignes de la table des matières. */
  maxEntries: number;
  maxBytes: number;
  maxFileBytes: number;
  /** Niveaux au plus sous le nouveau dossier, fichier compris. */
  maxDepth: number;
}

/** Archive faite pour tromper : refusée en entier, rien n'en sort. */
export class UnsafeArchiveError extends Error {
  readonly reason: 'escape' | 'overlap';

  constructor(reason: 'escape' | 'overlap') {
    super(`Archive refusée (${reason})`);
    this.name = 'UnsafeArchiveError';
    this.reason = reason;
  }
}

/** En-tête local d'une entrée, sans son nom : le contenu suivant ne peut pas commencer avant. */
const LOCAL_HEADER_BYTES = 30;

/** Noms d'un chemin, ou `UnsafeArchiveError` s'il est absolu ou remonte. */
function segmentsOf(path: string): string[] {
  // De vieux outils de Windows séparent par `\`, que le format interdit.
  const unified = path.replaceAll('\\', '/');
  const segments = unified.split('/');
  if (unified.startsWith('/') || /^[a-z]:/i.test(unified) || segments.includes('..')) {
    throw new UnsafeArchiveError('escape');
  }
  return segments.filter((s) => s !== '' && s !== '.');
}

/** Des entrées qui lisent les mêmes octets font d'une petite archive un contenu immense. */
function refuseOverlap(entries: readonly ListedEntry[]): void {
  let end = 0;
  for (const { offset, compressedBytes } of [...entries].sort((a, b) => a.offset - b.offset)) {
    if (offset < end) throw new UnsafeArchiveError('overlap');
    end = offset + LOCAL_HEADER_BYTES + compressedBytes;
  }
}

/** Ajoutés par macOS, sans intérêt ailleurs. */
const isMacNoise = (segments: readonly string[]) =>
  segments[0] === '__MACOSX' || segments.at(-1) === '.DS_Store';

export function planExtraction(
  entries: readonly ListedEntry[],
  limits: ExtractionLimits,
): ExtractionPlan {
  if (entries.length > limits.maxEntries) throw new ArchiveTooLargeError();
  // Tous les chemins d'abord : un seul qui s'échappe condamne l'archive, même parmi ceux que l'on ignore.
  const listed = entries.map((e, entry) => ({ ...e, entry, segments: segmentsOf(e.path) }));
  refuseOverlap(entries);

  const useful = listed.filter((e) => e.segments.length > 0 && !isMacNoise(e.segments));
  const root = useful[0]?.segments[0];
  const inOneFolder = useful.every(
    (e) => e.segments[0] === root && (e.segments.length > 1 || e.kind === 'folder'),
  );

  const folders = new Map<string, PlannedFolder & { id: string }>();
  const files: PlannedFile[] = [];
  const skipped: ExtractionPlan['skipped'] = [];
  const taken = new Set<string>();
  let totalBytes = 0;
  const count = () => {
    if (folders.size + files.length > limits.maxEntries) throw new ArchiveTooLargeError();
  };

  const suffixed = createSuffixer();

  /**
   * Clé d'unicité d'un nom dans un dossier : les noms ne contiennent jamais `/`. Le dossier y est désigné par un
   * numéro, pas par son chemin, que 64 niveaux rendraient long à comparer.
   */
  const inside = (parent: string, key: string) => `${parent}/${key}`;
  const joined = (parent: string | null, name: string) =>
    parent === null ? name : `${parent}/${name}`;

  /** Crée au besoin les dossiers de ce chemin ; rend le numéro et le chemin du dernier. */
  function folderAt(names: readonly { name: string; key: string }[]) {
    let at = { id: '', path: null as string | null };
    for (const { name, key } of names) {
      const full = inside(at.id, key);
      let folder = folders.get(full);
      if (folder === undefined) {
        folder = {
          id: String(folders.size),
          path: joined(at.path, name),
          name,
          key,
          parent: at.path,
        };
        folders.set(full, folder);
        taken.add(full);
        count();
      }
      at = { id: folder.id, path: folder.path };
    }
    return at;
  }

  const kept: { e: (typeof useful)[number]; names: { name: string; key: string }[] }[] = [];
  for (const e of useful) {
    const skip = (reason: SkipReason) => skipped.push({ path: e.path, reason });
    const segments = inOneFolder ? e.segments.slice(1) : e.segments;
    if (segments.length === 0) continue;
    if (e.kind === 'other') skip('link');
    else if (segments.length > limits.maxDepth) skip('depth');
    else if (e.kind === 'file' && !e.supported) skip('method');
    else if (e.kind === 'file' && e.sizeBytes > limits.maxFileBytes) skip('too-large');
    else {
      try {
        kept.push({ e, names: segments.map((s) => normalizeName(s)) });
      } catch (error) {
        if (!(error instanceof InvalidNameError)) throw error;
        skip('name');
      }
    }
  }

  // Les dossiers d'abord : un fichier qui porte le nom d'un dossier est renommé, jamais l'inverse.
  for (const { e, names } of kept) folderAt(e.kind === 'folder' ? names : names.slice(0, -1));
  for (const { e, names } of kept) {
    const last = names.at(-1);
    if (e.kind !== 'file' || last === undefined) continue;
    const parent = folderAt(names.slice(0, -1));
    const isTaken = (key: string) => taken.has(inside(parent.id, key));
    const free = isTaken(last.key) ? suffixed(last.name, 'file', isTaken, parent.id) : last;
    taken.add(inside(parent.id, free.key));
    totalBytes += e.sizeBytes;
    if (totalBytes > limits.maxBytes) throw new ArchiveTooLargeError();
    files.push({
      entry: e.entry,
      path: joined(parent.path, free.name),
      name: free.name,
      key: free.key,
      parent: parent.path,
      sizeBytes: e.sizeBytes,
    });
    count();
  }
  return {
    folders: [...folders.values()].map(({ path, name, key, parent }) => ({
      path,
      name,
      key,
      parent,
    })),
    files,
    skipped,
    totalBytes,
  };
}
