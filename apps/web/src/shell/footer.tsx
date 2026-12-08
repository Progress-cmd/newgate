import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

/** Pied de page de chaque écran : licence et lien vers le code source (AGPL §13). */
export function Footer() {
  const { t } = useTranslation();
  return (
    <footer className="border-t border-border px-4 py-4 text-sm sm:px-6 text-muted">
      <p>
        {t('footer.license')}{' '}
        <Link to="/source" className="text-accent underline">
          {t('footer.source')}
        </Link>
      </p>
    </footer>
  );
}
