// Fichiers que l'éditeur Office sait ouvrir (D-85). `core` décide ; ceci évite de proposer l'impossible.
import type { DriveNode } from '../../lib/api.ts';

// Mêmes valeurs que le module `drive` : gardé par tools/drive/editable-formats.test.ts.
export const MAX_EDITABLE_BYTES = 104_857_600;

/** Taille d'un texte que `core` accepte de modifier (D-129). */
export const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export const EDITABLE_EXTENSIONS: readonly string[] = ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'];

/** Extension en minuscules ; vide sans extension ou pour un nom qui n'est qu'une extension. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Reconnu au nom : rien d'autre ne distingue un Markdown d'un texte. */
export const isMarkdown = (name: string) =>
  ['md', 'markdown', 'mdown', 'mkd'].includes(extensionOf(name));

export const hasEditableFormat = (name: string) => EDITABLE_EXTENSIONS.includes(extensionOf(name));

/**
 * Texte que l'éditeur de texte sait ouvrir (D-129), avec le droit de le modifier. Reconnu au contenu une fois analysé,
 * au nom en attendant : `core` tranche.
 */
export const isEditableText = (node: DriveNode): boolean =>
  node.kind === 'file' &&
  node.access !== 'viewer' &&
  node.sizeBytes <= MAX_TEXT_BYTES &&
  (node.preview === 'text' || node.type === 'text') &&
  (node.scan === null || node.scan.status === 'clean' || node.scan.status === 'pending');

export function isEditable(node: DriveNode): boolean {
  return (
    node.kind === 'file' && node.sizeBytes <= MAX_EDITABLE_BYTES && hasEditableFormat(node.name)
  );
}
