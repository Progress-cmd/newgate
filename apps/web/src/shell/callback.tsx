import { Spinner } from '@newgate/ui';
import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { takeReturnPath } from '../lib/reauth.ts';
import { useSession } from '../lib/services.ts';
import { browserStorage } from '../lib/storage.ts';
import { PageLayout } from './page-layout.tsx';

/** Route du retour de Keycloak : la session le traite (session.start), puis retour à « / » ou à la page qui a demandé une reconnexion. */
export function CallbackPage() {
  const { t } = useTranslation();
  const session = useSession();
  const navigate = useNavigate();
  const settled = session.status !== 'loading';

  useEffect(() => {
    if (!settled) return;
    // Retour d'une reconnexion demandée par une page (mot de passe d'application) : on y revient.
    const back =
      session.status === 'authenticated' ? takeReturnPath(browserStorage('sessionStorage')) : null;
    void navigate({ to: back ?? '/', replace: true });
  }, [settled, session.status, navigate]);

  return (
    <PageLayout title={t('callback.title')}>
      <h1 className="mb-4 text-xl font-semibold">{t('callback.title')}</h1>
      <Spinner label={t('app.loading')} />
    </PageLayout>
  );
}
