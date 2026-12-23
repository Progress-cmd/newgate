import { Icon, type IconName, VisuallyHidden } from '@newgate/ui';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

export interface BarAction {
  id: string;
  label: string;
  icon: IconName;
  /** Pourquoi elle est indisponible, en clair. */
  unavailable?: string;
}

/** Barre de la sélection : elle reste en vue quand la page défile. */
export function SelectionBar({
  count,
  actions,
  onAction,
  onClear,
}: {
  count: number;
  actions: readonly BarAction[];
  onAction: (id: string) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const reasons = useId();
  return (
    <div className="@container z-20 bg-bg py-1 not-low:sticky not-low:top-0 sm:not-low:top-14">
      <div
        role="toolbar"
        aria-label={t('drive.selection.toolbar')}
        className="flex min-h-11 flex-wrap items-center gap-1 rounded-md bg-tint px-1 text-accent"
      >
        <button
          type="button"
          className="grid size-10 place-items-center rounded-md hover:bg-bg"
          onClick={onClear}
        >
          <Icon name="close" />
          <VisuallyHidden>{t('drive.selection.clear')}</VisuallyHidden>
        </button>
        <span className="me-auto font-semibold whitespace-nowrap">
          {t('drive.selection.count', { count })}
        </span>
        {actions.map(({ id, label, icon, unavailable }) => (
          <button
            key={id}
            type="button"
            title={unavailable ?? label}
            aria-disabled={unavailable === undefined ? undefined : true}
            aria-describedby={unavailable === undefined ? undefined : `${reasons}-${id}`}
            className="inline-flex min-h-10 min-w-10 items-center justify-center gap-2 rounded-md px-2 text-sm font-medium hover:bg-bg aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
            onClick={() => {
              if (unavailable === undefined) onAction(id);
            }}
          >
            <Icon name={icon} size={18} />
            {/* Barre étroite : l'icône seule se voit ; son nom reste lu et montré au survol. */}
            <span className="@max-4xl:sr-only">{label}</span>
            {unavailable !== undefined && (
              <span id={`${reasons}-${id}`} hidden>
                {unavailable}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
