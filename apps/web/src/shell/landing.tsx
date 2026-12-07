import { Alert, Button } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { SessionReason } from '../lib/session.ts';
import { useServices } from '../lib/services.ts';
import { PageLayout } from './page-layout.tsx';

/** Accueil public : se connecter, ou lire le code source, sans redirection automatique (D-37). */
export function Landing({ reason }: { reason: SessionReason | null }) {
  const { t } = useTranslation();
  const { auth } = useServices();
  return (
    <PageLayout title={t('landing.title')}>
      <div className="flex max-w-xl flex-col gap-6">
        <h1 className="text-xl font-semibold">{t('landing.title')}</h1>
        <p className="text-muted">{t('landing.tagline')}</p>
        {reason !== null && (
          <Alert tone={reason === 'session_expired' ? 'info' : 'error'}>
            {t(`login.errors.${reason}`)}
          </Alert>
        )}
        <div>
          <Button onClick={() => void auth.login()}>{t('landing.signIn')}</Button>
        </div>
      </div>
    </PageLayout>
  );
}
