// Filtres choisis d'une recherche (D-130) : chacun se retire, et tous ensemble.
import { Icon } from '@newgate/ui';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { chosenKeys, filterLabel, type SearchFilters } from './filters.ts';

export function ChosenFilters({
  filters,
  onChange,
}: {
  filters: SearchFilters;
  onChange: (filters: SearchFilters) => void;
}) {
  const { t, i18n } = useTranslation();
  const group = useRef<HTMLDivElement>(null);
  const keys = chosenKeys(filters);

  /** Le bouton cliqué disparaît : le focus va au filtre voisin, ou au bouton « Filtres ». */
  const change = (next: SearchFilters, index: number) => {
    const buttons = [...(group.current?.querySelectorAll<HTMLElement>('[data-filter]') ?? [])];
    const near = buttons.filter((_, i) => i !== index)[Math.min(index, buttons.length - 2)];
    (near ?? document.querySelector<HTMLElement>('[data-filters]'))?.focus();
    onChange(next);
  };

  return (
    <div
      ref={group}
      role="group"
      aria-label={t('drive.filters.active')}
      className="flex flex-wrap items-center gap-2"
    >
      {keys.map((key, index) => {
        const name = filterLabel(t, i18n.language, filters, key);
        return (
          <span
            key={key}
            className="inline-flex min-h-9 max-w-full items-center rounded-full border border-accent bg-tint ps-3 text-sm font-semibold text-accent"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
            <button
              type="button"
              data-filter={key}
              aria-label={t('drive.filters.remove', { name })}
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-surface pointer-coarse:size-11"
              onClick={() => {
                change({ ...filters, [key]: undefined }, index);
              }}
            >
              <Icon name="close" size={16} />
            </button>
          </span>
        );
      })}
      <button
        type="button"
        className="min-h-9 rounded-md px-2 text-sm font-semibold text-accent underline hover:bg-surface pointer-coarse:min-h-11"
        onClick={() => {
          document.querySelector<HTMLElement>('[data-filters]')?.focus();
          onChange({});
        }}
      >
        {t('drive.filters.clear')}
      </button>
    </div>
  );
}
