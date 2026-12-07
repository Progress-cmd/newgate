import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { PageLayout } from './page-layout.tsx';

export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <PageLayout title={t('notFound.title')}>
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t('notFound.title')}</h1>
        <p>{t('notFound.text')}</p>
        <Link to="/" className="text-accent underline">
          {t('notFound.home')}
        </Link>
      </div>
    </PageLayout>
  );
}
