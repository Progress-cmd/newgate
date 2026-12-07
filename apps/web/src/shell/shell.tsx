import { Alert, Button, Spinner } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../lib/auth.ts';
import { problemMessage } from '../lib/problems.ts';
import { useServices } from '../lib/services.ts';
import { AccountMenu } from './account-menu.tsx';
import { AppLauncher } from './app-launcher.tsx';
import { PageLayout } from './page-layout.tsx';

/** Shell de l'utilisateur connecté : navigation, lanceur, compte, accueil. */
export function Shell({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const me = useQuery({ queryKey: ['me', user.profile.sub], queryFn: () => api.getMe() });

  const navigation = (
    <nav aria-label={t('nav.main')} className="flex items-center gap-2">
      <AppLauncher />
      <AccountMenu user={user} me={me.data} />
    </nav>
  );

  return (
    <PageLayout title={t('shell.title')} header={navigation}>
      {me.data === undefined ? (
        <div className="flex flex-col gap-4">
          <h1 className="text-xl font-semibold">{t('shell.title')}</h1>
          {me.isError ? (
            <>
              <Alert tone="error">{problemMessage(t, me.error)}</Alert>
              <div>
                <Button variant="secondary" onClick={() => void me.refetch()}>
                  {t('shell.retry')}
                </Button>
              </div>
            </>
          ) : (
            <Spinner label={t('app.loading')} />
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold">
            {t('shell.welcome', { name: me.data.user.displayName })}
          </h1>
          <p className="text-muted">{t('shell.tenant', { name: me.data.tenant.name })}</p>
        </div>
      )}
    </PageLayout>
  );
}
