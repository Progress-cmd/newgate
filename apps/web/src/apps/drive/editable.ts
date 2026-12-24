// Fichiers que l'éditeur Office sait ouvrir (D-85). `core` décide ; ceci évite de proposer l'impossible.
import type { DriveNode } from '../../lib/api.ts';

// Mêmes valeurs que le module `drive` : gardé par tools/drive/editable-formats.test.ts.
export const MAX_EDITABLE_BYTES = 104_857_600;

export const EDITABLE_EXTENSIONS: readonly string[] = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'];

/** Extension en minuscules ; vide sans extension ou pour un nom qui n'est qu'une extension. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const hasEditableFormat = (name: string) => EDITABLE_EXTENSIONS.includes(extensionOf(name));

export function isEditable(node: DriveNode): boolean {
  return (
    node.kind === 'file' && node.sizeBytes <= MAX_EDITABLE_BYTES && hasEditableFormat(node.name)
  );
}
