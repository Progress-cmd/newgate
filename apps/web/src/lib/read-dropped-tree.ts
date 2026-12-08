// Contenu d'un glisser-déposer de dossiers (API File and Directory Entries) : Chrome rend les entrées
// d'un dossier par lots de 100, il faut relire jusqu'à un lot vide. Les dossiers vides sont gardés.

export interface DroppedFile {
  file: File;
  /** Nom du fichier, en NFC (macOS envoie du NFD). */
  name: string;
  /** Dossier relatif au dépôt (`''` à la racine, `A/B`), en NFC. */
  dir: string;
}

export interface DroppedTree {
  files: DroppedFile[];
  /** Tous les dossiers, parents d'abord, vides compris. */
  folders: string[];
}

interface Entry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
}
interface FileEntry extends Entry {
  file(ok: (file: File) => void, ko: (error: unknown) => void): void;
}
interface DirectoryEntry extends Entry {
  createReader(): { readEntries(ok: (e: Entry[]) => void, ko: (error: unknown) => void): void };
}

const nfc = (s: string) => s.normalize('NFC');

function readAll(entry: DirectoryEntry): Promise<Entry[]> {
  const reader = entry.createReader();
  const all: Entry[] = [];
  return new Promise((resolve, reject) => {
    const next = () => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        next();
      }, reject);
    };
    next();
  });
}

const fileOf = (entry: FileEntry) =>
  new Promise<File>((resolve, reject) => {
    entry.file(resolve, reject);
  });

export async function readDroppedTree(
  items: DataTransferItemList | readonly DataTransferItem[],
): Promise<DroppedTree> {
  const tree: DroppedTree = { files: [], folders: [] };
  // Les entrées doivent être prises pendant l'événement drop, avant toute attente.
  const roots = Array.from(items as ArrayLike<DataTransferItem>)
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry() as Entry | null)
    .filter((e): e is Entry => e !== null);

  async function visit(entry: Entry, dir: string): Promise<void> {
    if (entry.isFile) {
      const file = await fileOf(entry as FileEntry);
      tree.files.push({ file, name: nfc(file.name), dir });
      return;
    }
    if (!entry.isDirectory) return;
    const path = dir === '' ? nfc(entry.name) : `${dir}/${nfc(entry.name)}`;
    tree.folders.push(path);
    for (const child of await readAll(entry as DirectoryEntry)) await visit(child, path);
  }

  for (const root of roots) await visit(root, '');
  return tree;
}
