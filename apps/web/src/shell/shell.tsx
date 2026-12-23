import { Alert, Button, Spinner } from '@newgate/ui';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../lib/auth.ts';
import { problemMessage } from '../lib/problems.ts';
import { ShellLayout, useMe } from './shell-layout.tsx';

/** Accueil de l'utilisateur connecté. */
export function Shell({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const me = useMe(user);
  return (
    <ShellLayout user={user} width="text" title={t('shell.title')}>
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
    </ShellLayout>
  );
}
