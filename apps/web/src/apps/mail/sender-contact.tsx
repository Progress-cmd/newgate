// L'expéditeur d'un message et le carnet (D-136) : l'ajouter aux contacts, ou ouvrir sa fiche.
import { useAnnounce } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Mailbox, MailMessage } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';

/** À part : le formulaire ne sert qu'à qui ajoute un contact. */
const ContactForm = lazy(async () => ({
  default: (await import('../contacts/contact-form.tsx')).ContactForm,
}));

/** « Léa Durand » ou « DURAND, Léa » ; rien si le nom n'est qu'une adresse. La personne corrige au besoin. */
export function senderName(name: string | null): { given: string; family: string } {
  const text = (name ?? '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 200);
  if (text.includes('@')) return { given: '', family: '' };
  const comma = text.indexOf(',');
  if (comma > 0) {
    return { given: text.slice(comma + 1).trim(), family: text.slice(0, comma).trim() };
  }
  const space = text.indexOf(' ');
  return space < 0
    ? { given: text, family: '' }
    : { given: text.slice(0, space), family: text.slice(space + 1) };
}

/** Rien pour un message envoyé ou indésirable, ni si la vérification de l'expéditeur a échoué. */
const offered = (message: MailMessage, boxes: readonly Mailbox[]) =>
  !message.draft &&
  message.senderVerified !== false &&
  (message.from[0]?.email ?? '').includes('@') &&
  !boxes.some(
    ({ id, role }) => (role === 'sent' || role === 'junk') && message.mailboxIds.includes(id),
  );

const LINK = 'inline-flex min-h-6 items-center text-accent underline pointer-coarse:min-h-11';

export function SenderContact({
  message,
  boxes,
}: {
  message: MailMessage;
  boxes: readonly Mailbox[];
}) {
  const [sender] = message.from;
  if (sender === undefined || !offered(message, boxes)) return null;
  return <Offer key={sender.email} name={sender.name} email={sender.email} />;
}

function Offer({ name, email }: { name: string | null; email: string }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const wanted = email.toLowerCase();
  const found = useQuery({
    queryKey: ['contacts', 'sender', wanted],
    queryFn: async () => {
      const { items } = await api.listContacts({ query: wanted, limit: 20 });
      return items.find((c) => c.emails.some((e) => e.value.toLowerCase() === wanted))?.id ?? null;
    },
    // Un carnet injoignable ne gêne pas la lecture.
    retry: false,
    staleTime: 5 * 60_000,
  });
  const [adding, setAdding] = useState(false);
  const added = useRef(false);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    // Le bouton a laissé sa place au lien : le focus le suit.
    if (adding || !added.current) return;
    added.current = false;
    link.current?.focus();
  }, [adding]);

  return (
    <>
      {typeof found.data === 'string' && (
        <Link
          ref={link}
          to="/contacts/$contactId"
          params={{ contactId: found.data }}
          className={LINK}
        >
          {t('mail.sender.open')}
        </Link>
      )}
      {found.data === null && (
        <button
          type="button"
          className={LINK}
          onClick={() => {
            setAdding(true);
          }}
        >
          {t('mail.sender.add')}
        </button>
      )}
      {adding && (
        <Suspense>
          <ContactForm
            contact={null}
            start={{ ...senderName(name), email }}
            addressBookId={undefined}
            onClose={() => {
              setAdding(false);
            }}
            onSaved={() => {
              added.current = true;
              announce(t('contacts.announce.saved'));
            }}
          />
        </Suspense>
      )}
    </>
  );
}
