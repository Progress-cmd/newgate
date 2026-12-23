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
  useEffect(() => {
    if (open) panel.current?.focus();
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
            className="grid size-10 place-items-center rounded-md text-muted hover:bg-bg lg:hidden"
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
          <div className="max-sm:order-last max-sm:basis-full max-sm:pb-2 sm:mx-auto sm:max-w-2xl sm:flex-1">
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
            <div className="contents lg:sticky lg:top-14 lg:flex lg:h-[calc(100dvh-3.5rem)] lg:w-60 lg:shrink-0 lg:flex-col lg:gap-3 lg:border-e lg:border-border lg:p-3">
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
                  className="fixed inset-0 z-40 bg-black/40 lg:hidden"
                  onClick={close}
                />
              )}
              {/* Conteneur : il ferme la barre pour ses liens, son clavier et la sortie du focus. */}
              {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
              <div
                ref={panel}
                id={panelId}
                tabIndex={-1}
                className={cx(
                  'flex flex-1 flex-col overflow-y-auto outline-none max-lg:fixed max-lg:inset-y-0 max-lg:start-0 max-lg:z-50 max-lg:w-72 max-lg:max-w-[85vw] max-lg:bg-bg max-lg:p-3 max-lg:shadow-lg',
                  !open && 'max-lg:hidden',
                )}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape' || !open) return;
                  close();
                  toggle.current?.focus();
                }}
                onClick={(event) => {
                  if ((event.target as HTMLElement).closest('a') !== null) close();
                }}
                onBlur={(event) => {
                  // Le focus part vers le contenu : il ne doit pas rester caché dessous (WCAG 2.4.11).
                  const to = event.relatedTarget;
                  if (to === null || to === toggle.current) return;
                  if (!event.currentTarget.contains(to)) close();
                }}
              >
                <button
                  type="button"
                  className="mb-2 grid size-10 shrink-0 place-items-center rounded-md text-muted hover:bg-surface lg:hidden"
                  hidden={!open}
                  onClick={() => {
                    close();
                    toggle.current?.focus();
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
