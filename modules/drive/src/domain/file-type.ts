// Type d'un fichier d'après son extension, pour l'icône et le filtre (D-102). Indicatif : ce qui s'aperçoit ou
// s'édite dépend du contenu reconnu, jamais de ce type (D-94).
import { extensionOf } from './office.ts';

const EXTENSIONS = {
  document: ['doc', 'docx', 'docm', 'dot', 'dotx', 'odt', 'ott', 'rtf', 'pages'],
  spreadsheet: ['xls', 'xlsx', 'xlsm', 'xlsb', 'xltx', 'ods', 'ots', 'csv', 'tsv', 'numbers'],
  presentation: ['ppt', 'pptx', 'pptm', 'pps', 'ppsx', 'potx', 'odp', 'otp'],
  pdf: ['pdf'],
  image: [
    ...['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'svg', 'bmp', 'tif', 'tiff', 'heic', 'heif'],
    'ico',
  ],
  text: ['txt', 'md', 'markdown', 'rst', 'log', 'json', 'xml', 'yaml', 'yml', 'ini', 'toml'],
} as const satisfies Record<string, readonly string[]>;

export const FILE_TYPES = [
  'document',
  'spreadsheet',
  'presentation',
  'pdf',
  'image',
  'text',
  'other',
] as const;
export type FileType = (typeof FILE_TYPES)[number];

/** Ce qu'une recherche peut demander (D-130) : un type de fichier, ou les dossiers. */
export const SEARCH_TYPES = [...FILE_TYPES, 'folder'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

const BY_EXTENSION: ReadonlyMap<string, FileType> = new Map(
  Object.entries(EXTENSIONS).flatMap(([type, list]) =>
    list.map((ext) => [ext, type as FileType] as const),
  ),
);

export function fileTypeOf(name: string): FileType {
  return BY_EXTENSION.get(extensionOf(name)) ?? 'other';
}

/** Extensions d'un type ; pour `other`, celles de tous les autres types, à exclure. */
export function extensionsOf(type: FileType): { extensions: readonly string[]; excluded: boolean } {
  return type === 'other'
    ? { extensions: [...BY_EXTENSION.keys()], excluded: true }
    : { extensions: EXTENSIONS[type], excluded: false };
}
