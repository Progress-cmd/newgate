import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  type ComponentProps,
  type ComponentPropsWithRef,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
} from 'react';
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

export interface MenuItemProps extends ComponentPropsWithRef<typeof DropdownMenu.Item> {
  /**
   * Action indisponible : l'entrée reste visible et atteignable au clavier (`aria-disabled`, pas `disabled`
   * de Radix, qui la retire du parcours), n'a aucun effet, laisse le menu ouvert, et dit pourquoi en texte
   * visible, relié à l'entrée par `aria-describedby`.
   */
  unavailableReason?: ReactNode;
}

export function MenuItem({
  className,
  unavailableReason,
  onSelect,
  children,
  ...props
}: MenuItemProps) {
  const reasonId = useId();
  if (unavailableReason === undefined) {
    return (
      <DropdownMenu.Item className={cx(ITEM, className)} onSelect={onSelect} {...props}>
        {children}
      </DropdownMenu.Item>
    );
  }
  return (
    <DropdownMenu.Item
      className={cx(ITEM, 'group items-start', className)}
      {...props}
      aria-disabled="true"
      aria-describedby={reasonId}
      onSelect={(event) => {
        event.preventDefault();
      }}
    >
      <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
        <span>{children}</span>
        {/* Lue comme description de l'entrée, pas dans son nom. */}
        <span
          id={reasonId}
          aria-hidden="true"
          className="text-sm text-muted group-data-[highlighted]:text-accent-text"
        >
          {unavailableReason}
        </span>
      </span>
    </DropdownMenu.Item>
  );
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

export function MenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentPropsWithRef<typeof DropdownMenu.CheckboxItem>) {
  return (
    <DropdownMenu.CheckboxItem className={cx(ITEM, 'pl-8 relative', className)} {...props}>
      <DropdownMenu.ItemIndicator className="absolute left-3" aria-hidden="true">
        ✓
      </DropdownMenu.ItemIndicator>
      {children}
    </DropdownMenu.CheckboxItem>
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

export interface PointMenuProps {
  /** Où l'ouvrir, dans la fenêtre : un point (clic droit) ou le rectangle d'un bouton. Nul : fermé. */
  at: { x: number; y: number; width?: number; height?: number } | null;
  /** Nom du menu. */
  label: string;
  onClose: () => void;
  /** Vrai pour le bouton qui l'a ouvert : appuyer dessus ne le ferme pas, c'est à lui de le faire. */
  keepOpenFor?: (target: Element) => boolean;
  onCloseAutoFocus?: (event: Event) => void;
  align?: 'start' | 'end';
  children: ReactNode;
}

const SCROLLED_AWAY_PX = 8;

/**
 * Menu unique d'une longue liste, ouvert là où l'utilisateur le demande : un menu par ligne coûterait trop
 * cher. Il se ferme quand l'utilisateur fait défiler la page, sinon il resterait loin de sa ligne.
 */
export function PointMenu({
  at,
  label,
  onClose,
  keepOpenFor,
  onCloseAutoFocus,
  align = 'start',
  children,
}: PointMenuProps) {
  const open = at !== null;
  const close = useEffectEvent(onClose);
  useEffect(() => {
    if (!open) return;
    // Un défilement d'avant l'ouverture s'annonce parfois après elle : seul un vrai déplacement compte.
    let { scrollX, scrollY } = window;
    let height = document.documentElement.scrollHeight;
    const onScroll = () => {
      // La page a changé de hauteur (la liste s'est relue) : c'est le navigateur qui l'a fait défiler, pas
      // l'utilisateur. Fermer ici ôterait le menu sous son doigt.
      if (document.documentElement.scrollHeight !== height) {
        height = document.documentElement.scrollHeight;
        ({ scrollX, scrollY } = window);
        return;
      }
      const moved = Math.hypot(window.scrollX - scrollX, window.scrollY - scrollY);
      if (moved > SCROLLED_AWAY_PX) close();
    };
    window.addEventListener('scroll', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
    };
  }, [open]);
  return (
    // Toujours monté : Radix sait ainsi si l'ouverture vient du clavier, et place alors le focus sur la
    // première entrée.
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      {/* Ancre invisible : jamais atteinte au clavier ni lue. */}
      <DropdownMenu.Trigger
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none fixed"
        style={{
          left: at?.x ?? 0,
          top: at?.y ?? 0,
          width: at?.width ?? 0,
          height: at?.height ?? 0,
        }}
      />
      <MenuContent
        align={align}
        aria-labelledby={undefined}
        aria-label={label}
        onCloseAutoFocus={(event) => {
          // L'ancre ne prend jamais le focus.
          event.preventDefault();
          onCloseAutoFocus?.(event);
        }}
        onInteractOutside={(event) => {
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && keepOpenFor?.(target) === true) event.preventDefault();
        }}
      >
        {children}
      </MenuContent>
    </Menu>
  );
}
