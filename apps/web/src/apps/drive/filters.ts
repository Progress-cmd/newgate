// Filtres de la recherche de Fichiers (D-130) : ce que la page garde, et ce qu'elle demande au serveur.
import type { TFunction } from 'i18next';
import { z } from '../../lib/zod.ts';
import { type DriveSearchOptions, SEARCH_TYPES } from '../../lib/api.ts';

export const PERIODS = ['week', 'month', 'year'] as const;
const day = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);
const named = z.object({ id: z.string(), name: z.string() });

const schema = z.object({
  type: z.enum(SEARCH_TYPES).optional(),
  /** `from` et `to` : jours de l'appareil, `AAAA-MM-JJ`, compris ; vide : sans limite de ce côté. */
  when: z.union([z.enum(PERIODS), z.object({ from: day, to: day })]).optional(),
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

const localDay = (value: string, add = 0) => {
  const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
  return new Date(y, m - 1, d + add).toISOString();
};

/** Bornes d'une période, en jours entiers de l'appareil : la même demande du matin au soir. */
export function searchBounds(
  when: SearchFilters['when'],
  now: Date,
): { since?: string; before?: string } {
  if (when === undefined) return {};
  if (typeof when === 'object') {
    return {
      ...(when.from === '' ? {} : { since: localDay(when.from) }),
      ...(when.to === '' ? {} : { before: localDay(when.to, 1) }),
    };
  }
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const start = {
    week: () => new Date(y, m, d - 6),
    month: () => new Date(y, m, d - 29),
    year: () => new Date(y, 0, 1),
  }[when]();
  return { since: start.toISOString() };
}

export function searchOptions(filters: SearchFilters, now: Date): DriveSearchOptions {
  const { type, when, owner, within } = filters;
  return {
    ...(type === undefined ? {} : { type }),
    ...searchBounds(when, now),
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
    return t('drive.filters.inFolder', {
      name: within?.name === '' ? t('drive.root') : within?.name,
    });
  }
  if (key === 'owner') {
    if (owner === 'me') return t('drive.filters.mine');
    return typeof owner === 'object'
      ? t('drive.filters.ownerIs', { name: owner.name })
      : t('drive.filters.others');
  }
  if (typeof when !== 'object') return t(`drive.filters.${when ?? 'anyTime'}`);
  const format = new Intl.DateTimeFormat(language, { dateStyle: 'long' });
  const said = (value: string) => (value === '' ? '' : format.format(new Date(localDay(value))));
  const [from, to] = [said(when.from), said(when.to)];
  return t(`drive.filters.${from === '' ? 'until' : to === '' ? 'since' : 'between'}`, {
    from,
    to,
  });
}
