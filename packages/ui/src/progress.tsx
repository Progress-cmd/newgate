import { cx } from './class-names.ts';

export interface ProgressProps {
  /** Identifiant de l'élément qui nomme la barre (le nom du fichier). */
  labelledBy: string;
  /** Absent : progression indéterminée. */
  value?: number;
  max?: number;
  className?: string;
}

/** Barre de progression native, nommée ; jamais dans une région live. */
export function Progress({ labelledBy, value, max = 1, className }: ProgressProps) {
  return (
    <progress
      aria-labelledby={labelledBy}
      max={max}
      {...(value === undefined ? {} : { value })}
      className={cx(
        'h-2 w-full accent-accent',
        // Le fond natif, gris foncé, passe pour une barre pleine ; sans valeur, l'animation native reste.
        value !== undefined &&
          'appearance-none forced-colors:appearance-auto overflow-hidden rounded-full bg-border [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-accent',
        className,
      )}
    />
  );
}
