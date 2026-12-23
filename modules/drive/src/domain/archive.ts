// Contenu d'une archive ZIP : chemins, dans l'ordre où ils sont écrits. Pur : sans I/O.
import { normalizeName, withCopySuffix } from './names.ts';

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
 * de 255 caractères de 3 octets au plus.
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
  const write = (node: N, path: string) => {
    entries.push({ ...node, path });
    if (node.kind === 'file') return;
    const inside = (children.get(node.nodeId) ?? []).sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const { node: child } of inside) write(child, `${path}/${child.name}`);
  };
  const keys = top.map((n) => normalizeName(n.name).key);
  const taken = new Set(keys);
  top.forEach((node, i) => {
    const first = keys.indexOf(keys[i] ?? '') === i;
    const name = first ? node.name : untaken(node.name, taken, node.kind);
    taken.add(normalizeName(name).key);
    write(node, name);
  });
  return entries;
}

/** Nom du fichier : celui du seul élément, sinon du dossier d'où ils viennent tous, sinon un nom neutre. */
export function archiveName(names: readonly string[], from: string | null): string {
  const [only] = names;
  return `${names.length === 1 && only !== undefined ? only : (from ?? 'archive')}.zip`;
}
