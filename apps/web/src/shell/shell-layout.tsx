import { useQuery } from '@tanstack/react-query';
import type { AuthUser } from '../lib/auth.ts';
import { useServices } from '../lib/services.ts';
import { AccountMenu } from './account-menu.tsx';
import { AppFrame, type AppFrameProps } from './app-frame.tsx';

/** Profil de l'utilisateur connecté (partagé par toutes les pages du shell). */
export function useMe(user: AuthUser) {
  const { api } = useServices();
  return useQuery({ queryKey: ['me', user.profile.sub], queryFn: () => api.getMe() });
}

/** Page d'une appli, dans le cadre commun, pour l'utilisateur connecté. */
export function ShellLayout({
  user,
  ...frame
}: Omit<AppFrameProps, 'account'> & { user: AuthUser }) {
  const me = useMe(user);
  return <AppFrame account={<AccountMenu user={user} me={me.data} />} {...frame} />;
}
