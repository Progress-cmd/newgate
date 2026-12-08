import type { ComponentPropsWithRef } from 'react';
import { cx } from './class-names.ts';

/** Texte destiné aux technologies d'assistance seulement (nom d'un bouton-icône, type d'une ligne). */
export function VisuallyHidden({ className, ...props }: ComponentPropsWithRef<'span'>) {
  return <span className={cx('sr-only', className)} {...props} />;
}
