import type { ReactNode } from 'react';
import { cx } from './class-names.ts';

export type StatusTone = 'neutral' | 'warning' | 'danger';

export interface StatusBadgeProps {
  tone: StatusTone;
  /** Forme décorative : le texte dit déjà l'état, une couleur ne le porte jamais seule. */
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}

const TONES: Record<StatusTone, string> = {
  neutral: 'text-muted border-border',
  warning: 'text-warning-text border-warning-text',
  danger: 'text-danger-text border-danger-text',
};

/**
 * Mention d'état : texte toujours visible, icône décorative, bordure et fond de surface (jamais de fond
 * plein). Le texte peut passer à la ligne.
 */
export function StatusBadge({ tone, icon, className, children }: StatusBadgeProps) {
  return (
    <span
      className={cx(
        'inline-flex max-w-full items-start gap-1.5 rounded-md border bg-surface px-2 py-0.5 text-sm [overflow-wrap:anywhere]',
        TONES[tone],
        className,
      )}
    >
      {icon !== undefined && (
        <span aria-hidden="true" className="mt-0.5 inline-flex shrink-0">
          {icon}
        </span>
      )}
      <span className="min-w-0">{children}</span>
    </span>
  );
}
