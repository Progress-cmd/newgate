// Pages de l'appli Contacts, chargées à la demande par le routeur.
import { useParams } from '@tanstack/react-router';
import { RequireSession } from '../../shell/require-session.tsx';
import { ContactCard } from './contact-card.tsx';
import { ContactList } from './contact-list.tsx';

export function ContactsPage() {
  return <RequireSession>{(user) => <ContactList user={user} />}</RequireSession>;
}

export function ContactPage() {
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const params: unknown = useParams({ strict: false });
  const contactId = (params as { contactId?: string }).contactId ?? '';
  return (
    <RequireSession>
      {(user) => <ContactCard key={contactId} user={user} contactId={contactId} />}
    </RequireSession>
  );
}
