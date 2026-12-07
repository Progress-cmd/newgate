import { useTranslation } from 'react-i18next';
import { useServices } from '../lib/services.ts';
import { PageLayout } from './page-layout.tsx';

const LICENSE_URL = 'https://www.gnu.org/licenses/agpl-3.0.html';

/** Page publique « Code source » (AGPL §13) : licence et dépôt public. */
export function SourcePage() {
  const { t } = useTranslation();
  const { config } = useServices();
  const product = t('product.name');
  return (
    <PageLayout title={t('source.title')}>
      <div className="flex max-w-2xl flex-col gap-4">
        <h1 className="text-xl font-semibold">{t('source.title')}</h1>
        <p>{t('source.license', { product })}</p>
        {config.sourceUrl === null ? (
          <p>{t('source.notYetPublic', { product })}</p>
        ) : (
          <a href={config.sourceUrl} className="text-accent underline">
            {t('source.repository')}
          </a>
        )}
        <a href={LICENSE_URL} className="text-accent underline" hrefLang="en">
          {t('source.licenseText')}
        </a>
      </div>
    </PageLayout>
  );
}
