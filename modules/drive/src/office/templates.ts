// Documents vierges proposés par « Nouveau » (D-84). Fichiers binaires fabriqués une fois (voir
// templates/README.md), lus par core à la demande ; ils voyagent avec le code dans l'image.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const DOCUMENT_KINDS = ['document', 'spreadsheet', 'presentation'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export interface BlankTemplate {
  /** Extension du fichier créé, en minuscules et sans point. */
  extension: 'docx' | 'xlsx' | 'pptx';
  bytes: Uint8Array;
}

const EXTENSIONS = { document: 'docx', spreadsheet: 'xlsx', presentation: 'pptx' } as const;

/** Dossier des modèles, à côté du code. */
export const TEMPLATES_DIR = join(import.meta.dirname, 'templates');

const cache = new Map<DocumentKind, Promise<BlankTemplate>>();

/** Modèle du type demandé. Lève une erreur si le fichier manque : jamais un document vide. */
export function blankTemplate(kind: DocumentKind): Promise<BlankTemplate> {
  let loaded = cache.get(kind);
  if (loaded === undefined) {
    const extension = EXTENSIONS[kind];
    loaded = readFile(join(TEMPLATES_DIR, `blank.${extension}`)).then((bytes) => ({
      extension,
      bytes,
    }));
    // Un échec n'est pas gardé : le fichier peut revenir (déploiement en cours).
    loaded.catch(() => cache.delete(kind));
    cache.set(kind, loaded);
  }
  return loaded;
}
