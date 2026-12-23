import { Slot } from '@radix-ui/react-slot';
import type { ComponentPropsWithRef } from 'react';
import { cx } from './class-names.ts';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: ButtonVariant;
  /** Rend l'enfant unique (un lien, par exemple) avec l'apparence d'un bouton. */
  asChild?: boolean;
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-text hover:bg-accent-hover',
  secondary: 'border border-border bg-surface text-text hover:bg-bg',
  ghost: 'text-text hover:bg-surface',
  // Actions destructives et irréversibles (vider la corbeille).
  danger: 'bg-danger text-on-danger hover:bg-danger-hover',
};

/** Classes d'un bouton, pour un élément qui doit en avoir l'apparence sans en être un. */
export const buttonClasses = (variant: ButtonVariant, className?: string) =>
  cx(
    'inline-flex items-center justify-center gap-2 rounded-md px-4 py-2 text-md font-medium',
    'disabled:cursor-not-allowed disabled:opacity-60',
    // Indisponible mais focalisable : le bouton dit pourquoi et ne fait rien.
    'aria-disabled:cursor-not-allowed aria-disabled:opacity-60',
    VARIANTS[variant],
    className,
  );

export function Button({
  variant = 'primary',
  asChild = false,
  className,
  type,
  ...props
}: ButtonProps) {
  const classes = buttonClasses(variant, className);
  if (asChild) return <Slot className={classes} {...props} />;
  return <button type={type ?? 'button'} className={classes} {...props} />;
}
