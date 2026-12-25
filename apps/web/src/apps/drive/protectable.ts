// Fichiers qui portent leur propre mot de passe (D-115), et noms de leurs copies. `core` décide ; ceci évite de
// proposer l'impossible.
import type { DriveNode } from '../../lib/api.ts';
import { extensionOf } from './editable.ts';

// Mêmes valeurs que le module `drive` : gardé par tools/drive/protectable-formats.test.ts.
export const PROTECTABLE_EXTENSIONS: readonly string[] = ['pdf', 'docx', 'xlsx', 'pptx'];
export const MAX_PROTECTABLE_BYTES = 26_214_400;
export const MAX_DOCUMENT_PASSWORD_BYTES = 127;
const MAX_NAME = 255;

export const hasProtectableFormat = (name: string) =>
  PROTECTABLE_EXTENSIONS.includes(extensionOf(name));

/** Pourquoi le mot de passe ne peut pas aller dans le fichier lui-même : reste le ZIP. */
export type InsideRefusal = 'many' | 'type' | 'locked' | 'size';

export function insideRefusal(nodes: readonly DriveNode[]): InsideRefusal | null {
  const [node] = nodes;
  if (node?.kind !== 'file' || nodes.length > 1) return 'many';
  if (!hasProtectableFormat(node.name)) return 'type';
  if (node.locked) return 'locked';
  return node.sizeBytes > MAX_PROTECTABLE_BYTES ? 'size' : null;
}

/**
 * Document Office qui demande un mot de passe à l'ouverture. Pas un PDF : beaucoup ne sont chiffrés que pour limiter
 * l'impression, et s'ouvrent sans rien demander.
 */
export const asksPassword = (node: DriveNode) =>
  node.locked && hasProtectableFormat(node.name) && extensionOf(node.name) !== 'pdf';

function split(name: string): { base: string; tail: string } {
  const extension = extensionOf(name);
  const at = extension === '' ? name.length : name.length - extension.length - 1;
  return { base: name.slice(0, at), tail: name.slice(at) };
}

/** `Contrat.docx` → `Contrat (protégé).docx`, raccourci si besoin. */
export function protectedName(name: string, label: string): string {
  const { base, tail } = split(name);
  const end = ` (${label})${tail}`;
  // Pas la moitié d'un caractère à la coupure.
  return `${base.slice(0, MAX_NAME - end.length).replace(/[\ud800-\udbff]$/, '')}${end}`;
}

/** L'inverse ; un nom qui ne dit pas « protégé » dit que la copie, elle, ne l'est pas. */
export function plainName(name: string, label: string, plainLabel: string): string {
  const { base, tail } = split(name);
  const end = ` (${label})`;
  return base.endsWith(end) && base.length > end.length
    ? `${base.slice(0, -end.length)}${tail}`
    : protectedName(name, plainLabel);
}
