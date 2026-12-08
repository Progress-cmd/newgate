import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../lib/auth.ts';
import { useServices } from '../lib/services.ts';
import { AccountMenu } from './account-menu.tsx';
import { AppLauncher } from './app-launcher.tsx';
import { PageLayout } from './page-layout.tsx';

/** Profil de l'utilisateur connecté (partagé par toutes les pages du shell). */
export function useMe(user: AuthUser) {
  const { api } = useServices();
  return useQuery({ queryKey: ['me', user.profile.sub], queryFn: () => api.getMe() });
}

/** Page d'une appli : en-tête du shell (lanceur, compte) et contenu. */
export function ShellLayout({
  user,
  title,
  children,
}: {
  user: AuthUser;
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const me = useMe(user);
  const navigation = (
    <nav aria-label={t('nav.main')} className="flex min-w-0 items-center gap-1 sm:gap-2">
      <AppLauncher />
      <AccountMenu user={user} me={me.data} />
    </nav>
  );
  return (
    <PageLayout title={title} header={navigation}>
      {children}
    </PageLayout>
  );
}
