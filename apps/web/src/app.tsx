import { LiveRegionProvider } from '@newgate/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { createBrowserHistory, createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { useState } from 'react';
import { I18nextProvider } from 'react-i18next';
import { type Services, ServicesContext } from './lib/services.ts';
import { createAppRouter } from './router.tsx';

export interface AppProps {
  services: Services;
  /** Chemin de départ en mémoire (tests) ; sinon l'historique du navigateur. */
  initialPath?: string;
}

export function App({ services, initialPath }: AppProps) {
  const [router] = useState(() =>
    createAppRouter(
      initialPath === undefined
        ? createBrowserHistory()
        : createMemoryHistory({ initialEntries: [initialPath] }),
    ),
  );
  return (
    <ServicesContext value={services}>
      <I18nextProvider i18n={services.i18n}>
        <QueryClientProvider client={services.queryClient}>
          <LiveRegionProvider>
            <RouterProvider router={router} />
          </LiveRegionProvider>
        </QueryClientProvider>
      </I18nextProvider>
    </ServicesContext>
  );
}
