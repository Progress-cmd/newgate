import { cx, Icon, SkipLink, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppRail } from './app-rail.tsx';
import { Footer } from './footer.tsx';
import { MAIN_ID } from './page-layout.tsx';
import { useDocumentTitle } from './use-document-title.ts';

export interface Sidebar {
  /** Action principale de l'appli : en tête de la barre, flottante sur petit écran. */
  action?: ReactNode;
  /** Sur petit écran, l'action flottante gênerait cette page : seulement dans la barre, sur grand écran. */
  actionOnlyWide?: boolean;
  content: ReactNode;
  /** Nom du bouton qui ouvre la barre sur petit écran ; « Menu » par défaut. */
  label?: string;
}

export interface AppFrameProps {
  title: string;
  account: ReactNode;
  sidebar?: Sidebar | undefined;
  search?: ReactNode;
  /** `text` : largeur de lecture, pour une page faite surtout de texte. */
  width?: 'full' | 'text';
  children: ReactNode;
}

/** Menu ou dialogue ouvert depuis la barre latérale : par-dessus elle, il ne la quitte pas. */
const isOverlay = (target: EventTarget) =>
  target instanceof Element && target.closest('[role="menu"], dialog') !== null;

/**
 * Cadre des applis (D-101) : barre du haut, applis, barre latérale, contenu. C'est la page qui défile, pas le
 * contenu seul : le clavier, le zoom et la barre d'adresse des téléphones marchent comme sur tout site.
 */
export function AppFrame({
  title,
  account,
  sidebar,
  search,
  width = 'full',
  children,
}: AppFrameProps) {
  const { t } = useTranslation();
  useDocumentTitle(title);
  const product = t('product.name');
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
  };
  const dismiss = () => {
    close();
    toggle.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    panel.current?.focus();
    // Écran élargi (tablette tournée) : la barre est de nouveau en place, elle ne doit pas revenir ensuite.
    const wide = window.matchMedia('(width >= 64rem)');
    const onChange = (event: { matches: boolean }) => {
      if (event.matches) setOpen(false);
    };
    wide.addEventListener('change', onChange);
    return () => {
      wide.removeEventListener('change', onChange);
    };
  }, [open]);

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-text max-sm:not-low:pb-16">
      <SkipLink targetId={MAIN_ID}>{t('nav.skip')}</SkipLink>
      <header className="z-30 flex min-h-14 flex-wrap items-center gap-x-3 bg-surface px-2 sm:not-low:sticky sm:not-low:top-0 sm:px-4">
        {sidebar !== undefined && (
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            className="grid size-11 place-items-center rounded-md text-muted hover:bg-bg lg:hidden"
            onClick={() => {
              setOpen(!open);
            }}
          >
            <Icon name="menu" />
            <VisuallyHidden>{sidebar.label ?? t('nav.menu')}</VisuallyHidden>
          </button>
        )}
        <Link
          to="/"
          className="shrink-0 rounded-md px-1 text-lg font-semibold"
          aria-label={t('nav.home', { product })}
        >
          {product}
        </Link>
        {search !== undefined && (
          <div className="max-sm:order-last max-sm:basis-full max-sm:px-2 max-sm:pb-3 sm:mx-auto sm:max-w-2xl sm:flex-1">
            {search}
          </div>
        )}
        <div className={cx('ms-auto flex min-w-0 justify-end', search !== undefined && 'sm:ms-0')}>
          {account}
        </div>
      </header>
      <div className="flex min-w-0 flex-1 flex-col sm:flex-row">
        <AppRail />
        <div className="flex min-w-0 flex-1 max-lg:low:flex-wrap border-t border-border bg-bg sm:rounded-tl-xl sm:border-s">
          {sidebar !== undefined && (
            <div className="contents lg:not-low:sticky lg:not-low:top-14 lg:not-low:h-[calc(100dvh-3.5rem)] lg:flex lg:w-60 lg:shrink-0 lg:flex-col lg:gap-3 lg:border-e lg:border-border lg:p-1.5">
              {sidebar.action !== undefined && (
                <div
                  className={cx(
                    'max-lg:low:basis-full max-lg:low:px-4 max-lg:low:pt-3 max-lg:not-low:fixed max-lg:not-low:end-4 max-lg:not-low:bottom-4 max-lg:not-low:z-20 max-lg:not-low:rounded-md max-lg:not-low:shadow-lg max-sm:not-low:bottom-20 lg:*:w-full',
                    sidebar.actionOnlyWide === true && 'max-lg:hidden',
                  )}
                >
                  {sidebar.action}
                </div>
              )}
              {open && (
                // Au doigt et à la souris seulement : au clavier, Échap et « Fermer le menu ».
                <button
                  type="button"
                  aria-hidden="true"
                  tabIndex={-1}
                  data-backdrop=""
                  className="fixed inset-0 z-40 bg-black/40 lg:hidden"
                  // Sans prendre le focus : il revient au bouton du menu.
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={dismiss}
                />
              )}
              {/* `relative` : un texte masqué, en position absolue, reste dans la zone qui défile. */}
              {/* Conteneur : il ferme la barre pour ses liens, son clavier et la sortie du focus. */}
              {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
              <div
                ref={panel}
                id={panelId}
                role="group"
                aria-label={sidebar.label ?? t('nav.menu')}
                data-drawer={open ? 'open' : undefined}
                tabIndex={-1}
                className={cx(
                  'flex flex-1 flex-col overflow-y-auto outline-none lg:relative lg:p-1.5 max-lg:fixed max-lg:inset-y-0 max-lg:start-0 max-lg:z-50 max-lg:w-72 max-lg:max-w-[85vw] max-lg:bg-bg max-lg:p-3 max-lg:shadow-lg',
                  !open && 'max-lg:hidden',
                )}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !open || isOverlay(event.target)) return;
                  // Traité ici : la page derrière n'a rien à fermer.
                  event.preventDefault();
                  dismiss();
                }}
                onClick={(event) => {
                  const target = event.target as HTMLElement;
                  if (target.closest('a') !== null) close();
                  // Aucune page ne s'ouvre pour reprendre le focus : il revient au bouton du menu.
                  else if (open && target.closest('[data-closes-drawer]') !== null) dismiss();
                }}
                onBlur={(event) => {
                  // Le focus part vers le contenu : il ne doit pas rester caché dessous (WCAG 2.4.11).
                  const to = event.relatedTarget;
                  if (to === null || to === toggle.current || isOverlay(to)) return;
                  if (!event.currentTarget.contains(to)) close();
                }}
              >
                <button
                  type="button"
                  className="mb-2 grid size-11 shrink-0 place-items-center rounded-md text-muted hover:bg-surface lg:hidden"
                  hidden={!open}
                  onClick={() => {
                    dismiss();
                  }}
                >
                  <Icon name="close" />
                  <VisuallyHidden>{t('nav.closeMenu')}</VisuallyHidden>
                </button>
                {sidebar.content}
              </div>
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col max-lg:low:basis-full">
            <main
              id={MAIN_ID}
              className={cx(
                'w-full flex-1 px-4 py-5 outline-none sm:px-6',
                width === 'text' && 'max-w-3xl',
              )}
            >
              {children}
            </main>
            {/* L'action flottante ne couvre jamais le lien vers le code source. */}
            <Footer className={cx(sidebar?.action !== undefined && 'max-lg:not-low:pb-20')} />
          </div>
        </div>
      </div>
    </div>
  );
}
