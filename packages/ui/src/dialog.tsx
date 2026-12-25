import { type ReactNode, useEffect, useEffectEvent, useId, useRef } from 'react';
import { cx } from './class-names.ts';

export interface DialogProps {
  open: boolean;
  /** Appelé quand l'utilisateur ferme (Échap, bouton) : le parent repasse `open` à faux. */
  onClose: () => void;
  title: ReactNode;
  /** `fullscreen` : tout l'écran, un en-tête bordé et le focus sur le titre. */
  variant?: 'modal' | 'fullscreen';
  /** Sous le titre, dans l'en-tête. */
  subtitle?: ReactNode;
  /** Commandes de l'en-tête, après le titre. */
  actions?: ReactNode;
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

const firstFocus = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLElement>('[data-autofocus]') ??
  dialog.querySelector<HTMLElement>(FOCUSABLE);

/**
 * Boîte de dialogue modale native (`<dialog>` + showModal) : le navigateur piège le focus, rend le
 * reste inerte et ferme sur Échap, sans style injecté. Le focus va sur `[data-autofocus]` (sinon le
 * premier élément focusable) et revient à `returnFocusTo` (sinon à l'élément d'origine).
 */
export function Dialog({
  open,
  onClose,
  title,
  variant = 'modal',
  subtitle,
  actions,
  description,
  returnFocusTo,
  children,
  className,
  dismissible = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const full = variant === 'fullscreen';
  const previous = useRef<Element | null>(null);
  // Fermeture par le navigateur (Échap) : prévenir le parent s'il croit le dialogue ouvert.
  const closedByBrowser = useEffectEvent((dialog: HTMLDialogElement) => {
    if (!open) return;
    if (dismissible) {
      onClose();
      return;
    }
    // Chrome ferme au second Échap rapide sans qu'on puisse l'annuler : l'action en cours garde son dialogue.
    if (!dialog.open) dialog.showModal();
    firstFocus(dialog)?.focus();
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
      const target = firstFocus(dialog);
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
      closedByBrowser(dialog);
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
      // `cx` ne résout pas les conflits : les deux présentations ne partagent aucune classe de boîte. Jamais de
      // `flex` sur `<dialog>` : fermé, il resterait visible.
      className={cx(
        full
          ? 'm-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-bg p-0 text-text'
          : 'm-auto w-[min(32rem,calc(100vw-2rem))] rounded-md border border-border bg-bg p-4 text-text shadow-lg sm:p-6',
        'backdrop:bg-black/50',
        className,
      )}
    >
      {open && (
        <div
          className={
            full
              ? 'flex h-full flex-col overflow-auto pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]'
              : 'flex flex-col gap-4 max-sm:gap-5'
          }
        >
          {full ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-border p-2 sm:items-start sm:justify-end sm:px-4">
              {/* À partir de 640 px, le sous-titre passe à côté du titre : une ligne de moins. */}
              {/* 24 rem : 14 pour le titre, le reste pour la position ; les commandes passent sinon à la ligne. */}
              {/* Téléphone : le titre sur une ligne, puis le sous-titre et les commandes sur la même. */}
              <div className="min-w-0 max-sm:contents sm:flex sm:min-w-[min(24rem,100%)] sm:flex-1 sm:items-baseline sm:gap-3">
                <h2
                  id={titleId}
                  tabIndex={-1}
                  data-autofocus=""
                  className="line-clamp-2 text-lg font-semibold [overflow-wrap:anywhere] max-sm:line-clamp-1 max-sm:basis-full"
                >
                  {title}
                </h2>
                <div className="max-sm:flex-1 sm:shrink-0">{subtitle}</div>
              </div>
              {/* Texte agrandi sur un écran étroit : les commandes passent à la ligne, aucune ne sort. */}
              {actions !== undefined && (
                <div className="flex flex-wrap gap-2 max-sm:justify-end">{actions}</div>
              )}
            </div>
          ) : (
            <>
              <h2 id={titleId} className="text-lg font-semibold [overflow-wrap:anywhere]">
                {title}
              </h2>
              {subtitle}
              {actions}
            </>
          )}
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
