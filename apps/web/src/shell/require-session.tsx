import { Spinner } from '@newgate/ui';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../lib/auth.ts';
import { useSession } from '../lib/services.ts';
import { Landing } from './landing.tsx';
import { PageLayout } from './page-layout.tsx';

/** Contenu réservé à une session ouverte ; sinon l'accueil public (sans redirection, D-37). */
export function RequireSession({ children }: { children: (user: AuthUser) => ReactNode }) {
  const { t } = useTranslation();
  const session = useSession();
  if (session.status === 'authenticated') return children(session.user);
  if (session.status === 'anonymous') return <Landing reason={session.reason} />;
  return (
    <PageLayout title={t('app.loading')}>
      <Spinner label={t('app.loading')} />
    </PageLayout>
  );
}
