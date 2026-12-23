// Où l'on est dans Fichiers : lu dans le chemin de la page.
export type Place =
  | { kind: 'root' }
  | { kind: 'folder'; folderId: string }
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'search' }
  | { kind: 'trash' };

export function placeOf(pathname: string): Place {
  const part = pathname.split('/')[2] ?? '';
  if (part === '') return { kind: 'root' };
  if (part === 'recent' || part === 'favorites' || part === 'search' || part === 'trash') {
    return { kind: part };
  }
  return { kind: 'folder', folderId: decodeURIComponent(part) };
}

/**
 * Texte cherché, gardé dans l'état de l'historique et non dans l'adresse : elle passerait par les journaux du
 * serveur mandataire. `from` : la page d'avant la recherche est l'entrée précédente de l'historique.
 */
export interface SearchState {
  q: string;
  from: boolean;
}

export function searchStateOf(state: unknown): SearchState {
  const found = (state as { driveSearch?: unknown } | undefined)?.driveSearch;
  const { q, from } = (typeof found === 'object' && found !== null ? found : {}) as {
    q?: unknown;
    from?: unknown;
  };
  return { q: typeof q === 'string' ? q : '', from: from === true };
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    driveSearch?: SearchState;
  }
}
