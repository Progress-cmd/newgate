import { RequireSession } from './require-session.tsx';
import { Shell } from './shell.tsx';

/** Route « / » : le shell si une session existe, sinon l'accueil public. */
export function HomePage() {
  return <RequireSession>{(user) => <Shell user={user} />}</RequireSession>;
}
