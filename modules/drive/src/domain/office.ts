// Règles de l'édition Office (D-84, D-87), sans I/O.

/** Document modifiable le plus gros (100 Mio). */
export const MAX_EDITABLE_BYTES = 104_857_600;

/** Extensions modifiables, en minuscules et sans point ; `zip` : le contenu doit être une archive ZIP. */
export type EditableFormats = ReadonlyMap<string, { zip: boolean }>;

export const EDITABLE_FORMATS: EditableFormats = new Map(
  ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].map((ext) => [ext, { zip: true }]),
);

/** Extension en minuscules, sans point ; vide si le nom n'en a pas. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const ZIP_SIGNATURE_BYTES = 4;

export function hasZipSignature(start: Uint8Array): boolean {
  return [0x50, 0x4b, 0x03, 0x04].every((byte, i) => start[i] === byte);
}

/**
 * Ce que devient le contenu remplacé par un enregistrement (D-87) : au plus une version par verrou et
 * par jeton, et jamais le travail d'une autre session remplacé sans trace.
 *
 * Un verrou déjà archivé garantit que le contenu courant a été écrit sous lui : tant qu'il vit, rien
 * d'autre qu'un enregistrement sous ce verrou ne change le contenu (la restauration est refusée).
 */
export function replacement(s: {
  lockArchived: boolean;
  tokenArchived: boolean;
  writtenByToken: boolean;
}): 'archive' | 'replace' | 'refuse' {
  if (s.lockArchived) return 'replace';
  if (!s.tokenArchived) return 'archive';
  return s.writtenByToken ? 'replace' : 'refuse';
}
