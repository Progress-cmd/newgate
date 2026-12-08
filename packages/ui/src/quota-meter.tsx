import { useId } from 'react';
import { cx } from './class-names.ts';

export interface QuotaMeterProps {
  /** Libellé visible (« Espace utilisé »), qui nomme la jauge. */
  label: string;
  used: number;
  limit: number;
  /** Valeur en mots (« 1,2 Go sur 5 Go ») : affichée et reprise par aria-valuetext. */
  valueText: string;
  /** Texte affiché à partir de 80 % : l'alerte ne repose pas sur la couleur seule. */
  nearlyFullText: string;
  className?: string;
}

const LOW = 0.8;
const HIGH = 0.95;

/** Jauge d'espace de stockage. */
export function QuotaMeter({
  label,
  used,
  limit,
  valueText,
  nearlyFullText,
  className,
}: QuotaMeterProps) {
  const labelId = useId();
  const max = Math.max(limit, 1);
  const nearlyFull = used >= max * LOW;
  return (
    <div className={cx('flex flex-col gap-1 text-sm', className)}>
      <span id={labelId} className="font-medium">
        {label}
      </span>
      <meter
        aria-labelledby={labelId}
        aria-valuetext={valueText}
        min={0}
        max={max}
        value={Math.min(used, max)}
        low={max * LOW}
        high={max * HIGH}
        optimum={0}
        className="h-2 w-full"
      />
      <span className="text-muted">{valueText}</span>
      {nearlyFull && <span className="font-medium text-danger-text">{nearlyFullText}</span>}
    </div>
  );
}
