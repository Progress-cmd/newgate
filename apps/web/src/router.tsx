// Routes de l'interface, déclarées en code (D-37).
import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  type RouterHistory,
} from '@tanstack/react-router';
import { calendarSearch } from './apps/calendar/search.ts';
import { composeSearch } from './apps/mail/search.ts';
import { CALLBACK_PATH } from './lib/auth.ts';
import { CallbackPage } from './shell/callback.tsx';
import { HomePage } from './shell/home.tsx';
import { LeftFailureProvider } from './shell/left-failure.tsx';
import { NotFoundPage } from './shell/not-found.tsx';
import { SourcePage } from './shell/source-page.tsx';
import { SyncPage } from './shell/sync-page.tsx';

const rootRoute = createRootRoute({
  component: () => (
    <LeftFailureProvider>
      <Outlet />
    </LeftFailureProvider>
  ),
  notFoundComponent: NotFoundPage,
});

// Appli Fichiers : chargée à la demande. Une seule page pour toutes ses vues, que son chemin distingue : la
// barre du haut (et le texte en train d'y être tapé) reste en place de l'une à l'autre.
const driveRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'drive-browser',
  component: lazyRouteComponent(() => import('./apps/drive/pages.tsx'), 'DriveBrowserPage'),
});

// Appli Mail : une seule page pour ses dossiers, la recherche et le message ouvert, qui restent côte à côte.
const mailRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'mail-browser',
  component: lazyRouteComponent(() => import('./apps/mail/pages.tsx'), 'MailBrowserPage'),
});

// Appli Contacts : la liste et la fiche ouverte, côte à côte.
const contactsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/contacts',
  component: lazyRouteComponent(() => import('./apps/contacts/pages.tsx'), 'ContactsBrowserPage'),
});

const routeTree = rootRoute.addChildren([
  createRoute({ getParentRoute: () => rootRoute, path: '/', component: HomePage }),
  createRoute({ getParentRoute: () => rootRoute, path: CALLBACK_PATH, component: CallbackPage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/source', component: SourcePage }),
  createRoute({ getParentRoute: () => rootRoute, path: '/sync', component: SyncPage }),
  driveRoute.addChildren([
    createRoute({ getParentRoute: () => driveRoute, path: '/drive' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/shared' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/recent' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/favorites' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/search' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/trash' }),
    createRoute({ getParentRoute: () => driveRoute, path: '/drive/$folderId' }),
  ]),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/drive/edit/$fileId',
    component: lazyRouteComponent(() => import('./apps/drive/pages.tsx'), 'DriveEditorPage'),
  }),
  // À part : CodeMirror ne se charge qu'ici.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/drive/text/$fileId',
    component: lazyRouteComponent(() => import('./apps/drive/text-route.tsx'), 'DriveTextPage'),
  }),
  mailRoute.addChildren([
    createRoute({ getParentRoute: () => mailRoute, path: '/mail' }),
    createRoute({ getParentRoute: () => mailRoute, path: '/mail/$mailboxId' }),
    createRoute({ getParentRoute: () => mailRoute, path: '/mail/$mailboxId/$messageId' }),
  ]),
  // Brouillon, réponse ou transfert dans l'URL de rédaction.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/mail/compose',
    validateSearch: composeSearch,
    component: lazyRouteComponent(() => import('./apps/mail/pages.tsx'), 'ComposePage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/mail/addresses',
    component: lazyRouteComponent(() => import('./apps/mail/pages.tsx'), 'AddressesPage'),
  }),
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/mail/import',
    component: lazyRouteComponent(() => import('./apps/mail/pages.tsx'), 'ImportPage'),
  }),
  contactsRoute.addChildren([
    createRoute({ getParentRoute: () => contactsRoute, path: '/' }),
    createRoute({ getParentRoute: () => contactsRoute, path: '/$contactId' }),
  ]),
  // Appli Agenda : chargée à la demande, vue et jour dans l'URL.
  createRoute({
    getParentRoute: () => rootRoute,
    path: '/calendar',
    validateSearch: calendarSearch,
    component: lazyRouteComponent(() => import('./apps/calendar/pages.tsx'), 'CalendarPage'),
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
