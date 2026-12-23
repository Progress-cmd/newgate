import type { ReactNode } from 'react';
import { cx } from './class-names.ts';

export interface AlertProps {
  tone: 'error' | 'info';
  /** Faux : aucun rôle d'annonce, quand une région live dit déjà le même texte. Vrai par défaut. */
  live?: boolean;
  children: ReactNode;
}

/** Message annoncé aux lecteurs d'écran : immédiatement pour une erreur, poliment sinon. */
export function Alert({ tone, live = true, children }: AlertProps) {
  return (
    <div
      role={!live ? undefined : tone === 'error' ? 'alert' : 'status'}
      className={cx(
        'rounded-md border px-4 py-3',
        tone === 'error' ? 'border-danger text-danger-text' : 'border-border text-text',
        'bg-surface',
      )}
    >
      {children}
    </div>
  );
}
