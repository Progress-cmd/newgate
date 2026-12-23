// Tri d'un dossier : la préférence gardée sur l'appareil, et ce qu'elle demande au serveur.
import type { PreferenceValue } from '../../lib/preferences.ts';

export type SortKey = 'name' | 'modified' | 'size';
export interface Sort {
  key: SortKey;
  order: 'asc' | 'desc';
}
type SortValue = PreferenceValue<'drive.sort'>;

/** Choix proposés, avec la clé de leur libellé (`drive.sortBy.*`). */
export const SORTS: readonly { value: SortValue; label: string }[] = [
  { value: 'name:asc', label: 'nameAsc' },
  { value: 'name:desc', label: 'nameDesc' },
  { value: 'modified:desc', label: 'modifiedDesc' },
  { value: 'modified:asc', label: 'modifiedAsc' },
  { value: 'size:desc', label: 'sizeDesc' },
  { value: 'size:asc', label: 'sizeAsc' },
];

export function parseSort(value: SortValue): Sort {
  const [key, order] = value.split(':') as [SortKey, Sort['order']];
  return { key, order };
}

/** Un en-tête touché : l'autre sens s'il trie déjà, sinon le plus utile (A à Z, récent, gros). */
export function nextSort(current: Sort, key: SortKey): SortValue {
  const order =
    current.key === key
      ? current.order === 'asc'
        ? 'desc'
        : 'asc'
      : key === 'name'
        ? 'asc'
        : 'desc';
  return `${key}:${order}`;
}
