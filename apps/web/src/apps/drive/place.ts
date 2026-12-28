// Où l'on est dans Fichiers : lu dans le chemin de la page.
import { filtersOf, type SearchFilters } from './filters.ts';

export type Place =
  | { kind: 'root' }
  | { kind: 'folder'; folderId: string }
  | { kind: 'shared' }
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'search' }
  | { kind: 'trash' };

export function placeOf(pathname: string): Place {
  const part = pathname.split('/')[2] ?? '';
  if (part === '') return { kind: 'root' };
  if (
    part === 'shared' ||
    part === 'recent' ||
    part === 'favorites' ||
    part === 'search' ||
    part === 'trash'
  ) {
    return { kind: part };
  }
  return { kind: 'folder', folderId: decodeURIComponent(part) };
}

/**
 * Texte cherché et filtres (D-130), gardés dans l'état de l'historique et non dans l'adresse : elle passerait par les journaux du
 * serveur mandataire. `from` : la page d'avant la recherche est l'entrée précédente de l'historique.
 */
export interface SearchState {
  q: string;
  filters: SearchFilters;
  from: boolean;
}

export function searchStateOf(state: unknown): SearchState {
  const found = (state as { driveSearch?: unknown } | undefined)?.driveSearch;
  const { q, filters, from } = (typeof found === 'object' && found !== null ? found : {}) as {
    q?: unknown;
    filters?: unknown;
    from?: unknown;
  };
  return { q: typeof q === 'string' ? q : '', filters: filtersOf(filters), from: from === true };
}
