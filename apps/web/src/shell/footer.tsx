import { cx } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

/** Pied de page de chaque écran : licence et lien vers le code source (AGPL §13). */
export function Footer({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <footer
      className={cx('border-t border-border px-4 pt-4 pb-4 text-sm text-muted sm:px-6', className)}
    >
      <p>
        {t('footer.license')}{' '}
        <Link to="/source" className="text-accent underline">
          {t('footer.source')}
        </Link>
      </p>
    </footer>
  );
}
