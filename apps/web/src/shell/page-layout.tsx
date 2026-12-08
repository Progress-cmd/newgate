import { SkipLink } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Footer } from './footer.tsx';
import { useDocumentTitle } from './use-document-title.ts';

export const MAIN_ID = 'contenu';

export interface PageLayoutProps {
  /** Titre de la page (onglet du navigateur). */
  title: string;
  /** Contenu de l'en-tête à droite du nom du produit (navigation du shell). */
  header?: ReactNode;
  children: ReactNode;
}

/** Structure commune : lien d'évitement, en-tête, contenu principal, pied de page. */
export function PageLayout({ title, header, children }: PageLayoutProps) {
  const { t } = useTranslation();
  useDocumentTitle(title);
  const product = t('product.name');
  return (
    <div className="flex min-h-screen flex-col bg-bg text-text">
      <SkipLink targetId={MAIN_ID}>{t('nav.skip')}</SkipLink>
      <header className="relative flex items-center justify-between gap-2 border-b border-border px-4 py-3 sm:gap-4 sm:px-6">
        <Link
          to="/"
          className="shrink-0 text-lg font-semibold"
          aria-label={t('nav.home', { product })}
        >
          {product}
        </Link>
        {header}
      </header>
      <main
        id={MAIN_ID}
        className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 outline-none sm:px-6 sm:py-8"
      >
        {children}
      </main>
      <Footer />
    </div>
  );
}
