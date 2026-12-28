// Filtres d'une recherche (D-130), communs aux applis : le bouton, les filtres choisis et le choix d'une période.
import { Icon } from '@newgate/ui';
import { type ReactNode, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { FILTER_FIELD, type PeriodChoice, type PeriodProblem, WHENS } from './filters.ts';

/** À côté du champ de recherche ; `count` : filtres choisis. */
export function FilterButton({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { t } = useTranslation();
  const label =
    count === 0 ? t('common.filters.button') : t('common.filters.buttonCount', { count });
  return (
    <button
      type="button"
      data-filters=""
      aria-label={label}
      title={label}
      aria-haspopup="dialog"
      className="relative inline-flex h-10 min-w-10 shrink-0 items-center justify-center gap-2 rounded-md border border-border bg-bg px-2 text-text hover:bg-surface pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      onClick={onOpen}
    >
      <Icon name="filter" size={18} />
      <span className="max-lg:hidden">{t('common.filters.button')}</span>
      {count > 0 && (
        <span className="inline-flex size-5 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-text">
          {count}
        </span>
      )}
    </button>
  );
}

/** Filtres choisis : chacun se retire, et tous ensemble. */
export function ChosenFilters<K extends string>({
  chosen,
  onRemove,
  onClear,
}: {
  chosen: readonly { key: K; name: string }[];
  onRemove: (key: K) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const group = useRef<HTMLDivElement>(null);

  /** Le bouton cliqué disparaît : le focus va au filtre voisin, ou au bouton « Filtres ». */
  const leave = (index: number) => {
    const buttons = [...(group.current?.querySelectorAll<HTMLElement>('[data-filter]') ?? [])];
    const near = buttons.filter((_, i) => i !== index)[Math.min(index, buttons.length - 2)];
    (near ?? document.querySelector<HTMLElement>('[data-filters]'))?.focus();
  };

  return (
    <div
      ref={group}
      role="group"
      aria-label={t('common.filters.active')}
      className="flex flex-wrap items-center gap-2"
    >
      {chosen.map(({ key, name }, index) => (
        <span
          key={key}
          className="inline-flex min-h-9 max-w-full items-center rounded-full border border-accent bg-tint ps-3 text-sm font-semibold text-accent"
        >
          <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
          <button
            type="button"
            data-filter={key}
            aria-label={t('common.filters.remove', { name })}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-surface pointer-coarse:size-11"
            onClick={() => {
              leave(index);
              onRemove(key);
            }}
          >
            <Icon name="close" size={16} />
          </button>
        </span>
      ))}
      <button
        type="button"
        className="min-h-9 rounded-md px-2 text-sm font-semibold text-accent underline hover:bg-surface pointer-coarse:min-h-11"
        onClick={() => {
          document.querySelector<HTMLElement>('[data-filters]')?.focus();
          onClear();
        }}
      >
        {t('common.filters.clear')}
      </button>
    </div>
  );
}

export function FilterField({
  id,
  label,
  children,
}: {
  id: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

export function PeriodField({
  label,
  value,
  onValue,
  problem,
}: {
  label: string;
  value: PeriodChoice;
  onValue: (value: PeriodChoice) => void;
  problem: PeriodProblem | null;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { when, dates } = value;
  return (
    <>
      <FilterField id={id} label={label}>
        <select
          id={id}
          value={when}
          className={FILTER_FIELD}
          onChange={(e) => {
            onValue({ ...value, when: WHENS.find((w) => w === e.target.value) ?? '' });
          }}
        >
          {WHENS.map((option) => (
            <option key={option} value={option}>
              {t(`common.filters.${option === '' ? 'anyTime' : option}`)}
            </option>
          ))}
        </select>
      </FilterField>
      {when === 'dates' && (
        <div className="flex flex-col gap-1">
          <div className="grid grid-cols-2 gap-3 tight:grid-cols-1">
            {(['from', 'to'] as const).map((side) => (
              <FilterField key={side} id={`${id}-${side}`} label={t(`common.filters.${side}`)}>
                <input
                  id={`${id}-${side}`}
                  type="date"
                  min="1970-01-01"
                  max="9998-12-31"
                  value={dates[side]}
                  className={FILTER_FIELD}
                  {...(problem === null
                    ? {}
                    : { 'aria-invalid': true, 'aria-describedby': `${id}-error` })}
                  onChange={(e) => {
                    onValue({ when, dates: { ...dates, [side]: e.target.value } });
                  }}
                />
              </FilterField>
            ))}
          </div>
          {problem !== null && (
            <p id={`${id}-error`} role="alert" className="text-sm text-danger-text">
              {t(`common.filters.${problem}`)}
            </p>
          )}
        </div>
      )}
    </>
  );
}
