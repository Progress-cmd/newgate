import { Spinner } from '@newgate/ui';
import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useSession } from '../lib/services.ts';
import { PageLayout } from './page-layout.tsx';

/** Route du retour de Keycloak : la session le traite (session.start), puis retour à « / ». */
export function CallbackPage() {
  const { t } = useTranslation();
  const session = useSession();
  const navigate = useNavigate();
  const settled = session.status !== 'loading';

  useEffect(() => {
    if (settled) void navigate({ to: '/', replace: true });
  }, [settled, navigate]);

  return (
    <PageLayout title={t('callback.title')}>
      <h1 className="mb-4 text-xl font-semibold">{t('callback.title')}</h1>
      <Spinner label={t('app.loading')} />
    </PageLayout>
  );
}
