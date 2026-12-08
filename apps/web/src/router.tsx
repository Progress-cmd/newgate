// Routes de l'interface, déclarées en code (D-37).
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  type RouterHistory,
} from '@tanstack/react-router';
import { CALLBACK_PATH } from './lib/auth.ts';
import { CallbackPage } from './shell/callback.tsx';
import { HomePage } from './shell/home.tsx';
import { NotFoundPage } from './shell/not-found.tsx';
import { SourcePage } from './shell/source-page.tsx';

const rootRoute = createRootRoute({ component: Outlet, notFoundComponent: NotFoundPage });

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage }),
  createRoute({ getParentRoute: () => rootRoute, path: CALLBACK_PATH, component: CallbackPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/source', component: SourcePage }),
  // Appli Fichiers : chargée à la demande.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/drive',
    component: lazyRouteComponent(() => import('./apps/drive/pages.tsx'), 'DriveRootPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/drive/trash',
    component: lazyRouteComponent(() => import('./apps/drive/pages.tsx'), 'DriveTrashPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/drive/$folderId',
    component: lazyRouteComponent(() => import('./apps/drive/pages.tsx'), 'DriveFolderPage'),
  }),
]);

export function createAppRouter(history: RouterHistory) {
  return createRouter({ routeTree, history });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
