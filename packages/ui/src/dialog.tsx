import { type ReactNode, useEffect, useEffectEvent, useId, useRef } from 'react';
import { cx } from './class-names.ts';

export interface DialogProps {
  open: boolean;
  /** Appelé quand l'utilisateur ferme (Échap, bouton) : le parent repasse `open` à faux. */
  onClose: () => void;
  title: string;
  description?: ReactNode;
  /** Élément qui reprend le focus à la fermeture (le bouton d'actions de la ligne, par exemple). */
  returnFocusTo?: () => HTMLElement | null | undefined;
  children: ReactNode;
  className?: string;
  /**
   * Faux : Échap n'a aucun effet (l'événement `cancel` est annulé) ; à poser pendant une action qu'on ne peut
   * pas interrompre, pour que le dialogue ne se ferme pas à l'insu du parent. Vrai par défaut.
   */
  dismissible?: boolean;
}

const FOCUSABLE =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * Boîte de dialogue modale native (`<dialog>` + showModal) : le navigateur piège le focus, rend le
 * reste inerte et ferme sur Échap, sans style injecté. Le focus va sur `[data-autofocus]` (sinon le
 * premier élément focusable) et revient à `returnFocusTo` (sinon à l'élément d'origine).
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  returnFocusTo,
  children,
  className,
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const previous = useRef<Element | null>(null);
  // Fermeture par le navigateur (Échap) : prévenir le parent s'il croit le dialogue ouvert.
  const closedByBrowser = useEffectEvent(() => {
    if (open) onClose();
  });
  const keepOpen = useEffectEvent((event: Event) => {
    if (!dismissible) event.preventDefault();
  });
  const focusTarget = useEffectEvent(() => returnFocusTo?.());
  const shown = useRef(false);
  const restoreFocus = useEffectEvent(() => {
    const back = focusTarget() ?? previous.current;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
    previous.current = null;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    shown.current = open;
    if (open) {
      previous.current = document.activeElement;
      if (!dialog.open) dialog.showModal();
      const target =
        dialog.querySelector<HTMLElement>('[data-autofocus]') ??
        dialog.querySelector<HTMLElement>(FOCUSABLE);
      target?.focus();
      // Présélection d'un nom : sans son extension (`select-stem`) ou entier (`select-all`).
      if (target instanceof HTMLInputElement && target.dataset.autofocus === 'select-stem') {
        const dot = target.value.lastIndexOf('.');
        target.setSelectionRange(0, dot > 0 ? dot : target.value.length);
      } else if (target instanceof HTMLInputElement && target.dataset.autofocus === 'select-all') {
        target.select();
      }
      return;
    }
    if (dialog.open) dialog.close();
    restoreFocus();
  }, [open]);

  // Démonté encore ouvert (le parent le retire au lieu de passer open à faux) : rendre le focus.
  useEffect(
    () => () => {
      if (shown.current) restoreFocus();
    },
    [],
  );

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    const closed = () => {
      closedByBrowser();
    };
    const cancelled = (event: Event) => {
      keepOpen(event);
    };
    dialog.addEventListener('close', closed);
    dialog.addEventListener('cancel', cancelled);
    return () => {
      dialog.removeEventListener('close', closed);
      dialog.removeEventListener('cancel', cancelled);
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      className={cx(
        'm-auto w-[min(32rem,calc(100vw-2rem))] rounded-md border border-border bg-bg p-4 text-text shadow-lg sm:p-6',
        'backdrop:bg-black/50',
        className,
      )}
    >
      {open && (
        <div className="flex flex-col gap-4">
          <h2 id={titleId} className="text-lg font-semibold [overflow-wrap:anywhere]">
            {title}
          </h2>
          {description !== undefined && (
            <div id={descriptionId} className="text-muted">
              {description}
            </div>
          )}
          {children}
        </div>
      )}
    </dialog>
  );
}
