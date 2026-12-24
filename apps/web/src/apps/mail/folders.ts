// Dossiers dans leur arborescence : chacun sous celui qui le contient, avec son niveau et son chemin.
import type { Mailbox } from '../../lib/api.ts';

export interface PlacedFolder {
  box: Mailbox;
  /** 0 à la racine. */
  depth: number;
  /** Noms depuis la racine, le sien compris. */
  path: string[];
}

export function folderTree(
  boxes: readonly Mailbox[],
  nameOf: (box: Mailbox) => string = (box) => box.name,
): PlacedFolder[] {
  const known = new Set(boxes.map((box) => box.id));
  const placed: PlacedFolder[] = [];
  const add = (parent: string | null, depth: number, path: string[]) => {
    for (const box of boxes) {
      // Un parent inconnu : le dossier se montre à la racine plutôt que pas du tout.
      const own = box.parentId !== null && known.has(box.parentId) ? box.parentId : null;
      if (own !== parent) continue;
      const here = [...path, nameOf(box)];
      placed.push({ box, depth, path: here });
      add(box.id, depth + 1, here);
    }
  };
  add(null, 0, []);
  return placed;
}
