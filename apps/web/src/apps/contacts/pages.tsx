// Pages de l'appli Contacts, chargées à la demande par le routeur.
import { RequireSession } from '../../shell/require-session.tsx';
import { ContactsPage } from './contacts-page.tsx';

export function ContactsBrowserPage() {
  return <RequireSession>{(user) => <ContactsPage user={user} />}</RequireSession>;
}
