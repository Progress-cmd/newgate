// Contenu d'une archive ZIP : chemins, dans l'ordre où ils sont écrits. Pur : sans I/O.
import { ArchiveTooLargeError } from './errors.ts';
import { normalizeName, withCopySuffix } from './names.ts';

/**
 * Octets de l'ensemble des chemins au plus : le format les répète en fin d'archive, ils restent donc en mémoire
 * jusque-là. 10 000 chemins de 800 octets ; sans cette borne, des dossiers très profonds en feraient 500 Mio.
 */
const MAX_PATH_BYTES = 8 * 2 ** 20;

export interface ArchiveNode {
  nodeId: string;
  parentId: string | null;
  kind: 'folder' | 'file';
  name: string;
}

export type ArchiveEntry<N extends ArchiveNode = ArchiveNode> = N & {
  /** Relatif, séparé par `/`, sans barre finale. */
  path: string;
};

/** Ce nom, ou le même suffixé `(n)` s'il est pris, sans casse, au premier niveau de ces chemins. */
export function freeName(
  name: string,
  paths: Iterable<string>,
  kind: 'folder' | 'file' = 'file',
): string {
  const taken = new Set<string>();
  for (const path of paths) taken.add(normalizeName(path.split('/', 1)[0] ?? '').key);
  return untaken(name, taken, kind);
}

function untaken(name: string, taken: ReadonlySet<string>, kind: 'folder' | 'file'): string {
  let free = name;
  for (let n = 2; taken.has(normalizeName(free).key); n += 1) free = withCopySuffix(name, n, kind);
  return free;
}

/**
 * Les éléments choisis et tout ce qu'ils contiennent : chaque dossier avant son contenu, vide compris. Des éléments
 * choisis dans des dossiers différents peuvent porter le même nom : le premier le garde, les autres sont suffixés.
 *
 * Chaque nom repasse par `normalizeName`, qui refuse `/`, `\`, `:` et `..` : quoi que contienne la base, aucun
 * chemin ne sort du dossier où l'archive est ouverte. Un chemin tient dans les 65 535 octets du format : 64 niveaux
 * de 255 caractères de 3 octets au plus. `ArchiveTooLargeError` si leur somme dépasse MAX_PATH_BYTES.
 */
export function archiveEntries<N extends ArchiveNode>(
  selected: readonly string[],
  nodes: readonly N[],
): ArchiveEntry<N>[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const top = selected.flatMap((id) => byId.get(id) ?? []);
  const children = new Map<string, { node: N; key: string }[]>();
  for (const node of nodes) {
    if (node.parentId === null) continue;
    const siblings = children.get(node.parentId) ?? [];
    siblings.push({ node, key: normalizeName(node.name).key });
    children.set(node.parentId, siblings);
  }
  const entries: ArchiveEntry<N>[] = [];
  let pathBytes = 0;
  const write = (node: N, path: string) => {
    pathBytes += Buffer.byteLength(path);
    if (pathBytes > MAX_PATH_BYTES) throw new ArchiveTooLargeError();
    entries.push({ ...node, path });
    if (node.kind === 'file') return;
    const inside = (children.get(node.nodeId) ?? []).sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const { node: child } of inside) write(child, `${path}/${child.name}`);
  };
  const taken = new Set(top.map((n) => normalizeName(n.name).key));
  const written = new Set<string>();
  for (const node of top) {
    const { key } = normalizeName(node.name);
    const name = written.has(key) ? untaken(node.name, taken, node.kind) : node.name;
    written.add(key);
    taken.add(normalizeName(name).key);
    write(node, name);
  }
  return entries;
}

/** Nom du fichier : celui du seul élément, sinon du dossier d'où ils viennent tous, sinon un nom neutre. */
export function archiveName(names: readonly string[], from: string | null): string {
  const [only] = names;
  return `${names.length === 1 && only !== undefined ? only : (from ?? 'archive')}.zip`;
}
