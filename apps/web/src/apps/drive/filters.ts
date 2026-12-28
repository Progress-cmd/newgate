// Filtres de la recherche de Fichiers (D-130) : ce que la page garde, et ce qu'elle demande au serveur.
import type { TFunction } from 'i18next';
import { type DriveSearchOptions, SEARCH_TYPES } from '../../lib/api.ts';
import { z } from '../../lib/zod.ts';
import { periodBounds, periodLabel, periodSchema } from '../../shell/filters.ts';

const named = z.object({ id: z.string(), name: z.string() });

const schema = z.object({
  type: z.enum(SEARCH_TYPES).optional(),
  when: periodSchema.optional(),
  owner: z.union([z.enum(['me', 'others']), named]).optional(),
  within: named.optional(),
});
export type SearchFilters = z.infer<typeof schema>;
export type FilterKey = keyof SearchFilters;

/** Ce que l'historique a gardé ; rien de ce qui ne se lit plus (une version plus ancienne, par exemple). */
export const filtersOf = (kept: unknown): SearchFilters => schema.safeParse(kept).data ?? {};

const KEYS = ['type', 'when', 'owner', 'within'] as const satisfies readonly FilterKey[];
export const chosenKeys = (filters: SearchFilters) => KEYS.filter((k) => filters[k] !== undefined);
export const countFilters = (filters: SearchFilters) => chosenKeys(filters).length;

export function searchOptions(filters: SearchFilters, now: Date): DriveSearchOptions {
  const { type, when, owner, within } = filters;
  return {
    ...(type === undefined ? {} : { type }),
    ...periodBounds(when, now),
    ...(owner === undefined ? {} : { owner: typeof owner === 'string' ? owner : owner.id }),
    ...(within === undefined ? {} : { within: within.id }),
  };
}

/** Un filtre choisi, en quelques mots. */
export function filterLabel(
  t: TFunction,
  language: string,
  filters: SearchFilters,
  key: FilterKey,
): string {
  const { type, when, owner, within } = filters;
  if (key === 'type') return t(`drive.filter.${type ?? 'all'}`);
  if (key === 'within') {
    return t('common.filters.inFolder', {
      name: within?.name === '' ? t('drive.root') : within?.name,
    });
  }
  if (key === 'owner') {
    if (owner === 'me') return t('drive.filters.mine');
    return typeof owner === 'object'
      ? t('drive.filters.ownerIs', { name: owner.name })
      : t('drive.filters.others');
  }
  return when === undefined ? '' : periodLabel(t, language, when);
}
