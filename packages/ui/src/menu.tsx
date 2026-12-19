import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import type { ComponentProps, ComponentPropsWithRef } from 'react';
import { buttonClasses } from './button.tsx';
import { cx } from './class-names.ts';

/**
 * Menu déroulant accessible (Radix) : clavier, focus et rôles ARIA gérés. Non modal par défaut : le
 * mode modal bloque le défilement en injectant une balise <style>, refusée par la CSP stricte.
 */
export function Menu({ modal = false, ...props }: ComponentProps<typeof DropdownMenu.Root>) {
  return <DropdownMenu.Root modal={modal} {...props} />;
}
export const MenuRadioGroup = DropdownMenu.RadioGroup;

export interface MenuTriggerProps extends ComponentPropsWithRef<typeof DropdownMenu.Trigger> {
  /** `primary` : apparence du bouton principal, pour l'action la plus importante d'une page. */
  variant?: 'plain' | 'primary';
}

export function MenuTrigger({ className, variant = 'plain', ...props }: MenuTriggerProps) {
  return (
    <DropdownMenu.Trigger
      className={
        variant === 'primary'
          ? buttonClasses('primary', className)
          : cx(
              'inline-flex items-center gap-2 rounded-md px-3 py-2 text-md text-text hover:bg-surface',
              className,
            )
      }
      {...props}
    />
  );
}

export function MenuContent({
  className,
  sideOffset = 4,
  align = 'end',
  ...props
}: ComponentPropsWithRef<typeof DropdownMenu.Content>) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        sideOffset={sideOffset}
        align={align}
        className={cx(
          'z-50 min-w-56 max-w-[calc(100vw-2rem)] rounded-md border border-border bg-bg p-1 text-text shadow-lg max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto',
          className,
        )}
        {...props}
      />
    </DropdownMenu.Portal>
  );
}

const ITEM =
  'flex cursor-default select-none items-center gap-2 rounded-sm px-3 py-2 text-md outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-text';

export function MenuItem({ className, ...props }: ComponentPropsWithRef<typeof DropdownMenu.Item>) {
  return <DropdownMenu.Item className={cx(ITEM, className)} {...props} />;
}

export function MenuRadioItem({
  className,
  children,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenu.RadioItem>) {
  return (
    <DropdownMenu.RadioItem className={cx(ITEM, 'pl-8 relative', className)} {...props}>
      <DropdownMenu.ItemIndicator className="absolute left-3" aria-hidden="true">
        ✓
      </DropdownMenu.ItemIndicator>
      {children}
    </DropdownMenu.RadioItem>
  );
}

export function MenuLabel({
  className,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenu.Label>) {
  return (
    <DropdownMenu.Label className={cx('px-3 py-2 text-sm text-muted', className)} {...props} />
  );
}

export function MenuSeparator({
  className,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenu.Separator>) {
  return <DropdownMenu.Separator className={cx('my-1 h-px bg-border', className)} {...props} />;
}
