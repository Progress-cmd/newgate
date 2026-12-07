import { Spinner } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import { useSession } from '../lib/services.ts';
import { Landing } from './landing.tsx';
import { PageLayout } from './page-layout.tsx';
import { Shell } from './shell.tsx';

/** Route « / » : le shell si une session existe, sinon l'accueil public. */
export function HomePage() {
  const { t } = useTranslation();
  const session = useSession();
  if (session.status === 'authenticated') return <Shell user={session.user} />;
  if (session.status === 'anonymous') return <Landing reason={session.reason} />;
  return (
    <PageLayout title={t('app.loading')}>
      <Spinner label={t('app.loading')} />
    </PageLayout>
  );
}
