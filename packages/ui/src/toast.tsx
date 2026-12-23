import { type ReactNode, useEffect, useEffectEvent, useState } from 'react';
import { cx } from './class-names.ts';
import { Icon } from './icon.tsx';
import { VisuallyHidden } from './visually-hidden.tsx';

export interface ToastProps {
  message: ReactNode;
  action?: { label: string; onAction: () => void };
  closeLabel: string;
  onClose: () => void;
  /** Durée d'affichage, reprise entière quand le focus et le pointeur l'ont quitté. */
  durationMs?: number;
  className?: string;
}

/**
 * Message qui suit une action, avec de quoi la défaire. Il ne s'annonce pas lui-même : la page le dit par
 * `useAnnounce()`. Il reste tant qu'il a le focus ou le pointeur (WCAG 2.2.1).
 */
export function Toast({
  message,
  action,
  closeLabel,
  onClose,
  durationMs = 10_000,
  className,
}: ToastProps) {
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const held = focused || hovered;
  const expire = useEffectEvent(onClose);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => {
      expire();
    }, durationMs);
    return () => {
      clearTimeout(timer);
    };
  }, [held, durationMs]);
  return (
    // Le survol et le focus ne font que prolonger l'affichage : rien à activer sur le message lui-même.
    // eslint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      data-toast=""
      className={cx(
        'flex max-w-[min(36rem,calc(100vw-2rem))] items-center gap-2 rounded-md bg-text py-1.5 ps-4 pe-1.5 text-md text-bg shadow-lg',
        className,
      )}
      onPointerEnter={() => {
        setHovered(true);
      }}
      onPointerLeave={() => {
        setHovered(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={() => {
        setFocused(false);
      }}
    >
      <p className="min-w-0 flex-1 [overflow-wrap:anywhere]">{message}</p>
      {action !== undefined && (
        <button
          type="button"
          className="min-h-9 shrink-0 rounded-sm px-3 font-semibold underline underline-offset-4 focus-visible:outline-current"
          onClick={action.onAction}
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        className="grid size-9 shrink-0 place-items-center rounded-sm focus-visible:outline-current"
        onClick={onClose}
      >
        <Icon name="close" size={18} />
        <VisuallyHidden>{closeLabel}</VisuallyHidden>
      </button>
    </div>
  );
}
