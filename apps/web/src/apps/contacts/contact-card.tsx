import { Alert, Button, Dialog, Spinner, useAnnounce } from '@newgate/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Contact } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { ContactForm } from './contact-form.tsx';
import { telHref } from './phone.ts';
import { useContact, useRefreshContacts } from './queries.ts';

function addressLines(address: NonNullable<Contact['address']>): string[] {
  return [
    address.street,
    [address.postcode, address.locality].filter(Boolean).join(' '),
    address.region,
    address.country,
  ].filter((line): line is string => line !== undefined && line !== '');
}

/** Fiche d'un contact : tout est affiché comme du texte, aucune ressource distante. */
export function ContactCard({ user, contactId }: { user: AuthUser; contactId: string }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const navigate = useNavigate();
  const announce = useAnnounce();
  const refresh = useRefreshContacts();
  const contact = useContact(contactId);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const data = contact.data;

  const remove = async () => {
    try {
      await api.deleteContact(contactId);
      await refresh();
      announce(t('contacts.announce.deleted'));
      void navigate({ to: '/contacts' });
    } catch (caught) {
      setDeleting(false);
      setError(caught);
    }
  };

  return (
    <ShellLayout user={user} width="text" title={data?.name.full ?? t('contacts.title')}>
      <div className="flex flex-col gap-4">
        <Link to="/contacts" className="self-start text-accent underline">
          {t('contacts.back')}
        </Link>
        {contact.isPending && <Spinner label={t('app.loading')} />}
        {contact.isError && <Alert tone="error">{problemMessage(t, contact.error)}</Alert>}
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {data !== undefined && (
          <>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h1 className="text-xl font-semibold break-words">{data.name.full}</h1>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setDeleting(true);
                  }}
                >
                  {t('contacts.card.delete')}
                </Button>
                <Button
                  onClick={() => {
                    setEditing(true);
                  }}
                >
                  {t('contacts.card.edit')}
                </Button>
              </div>
            </div>
            <dl className="flex flex-col gap-4">
              {data.emails.length > 0 && (
                <div>
                  <dt className="text-sm text-muted">{t('contacts.card.emails')}</dt>
                  {data.emails.map((email, i) => (
                    <dd key={i} className="flex flex-wrap gap-2">
                      <a href={`mailto:${email.value}`} className="break-all text-accent underline">
                        {email.value}
                      </a>
                      <span className="text-sm text-muted">
                        {t(`contacts.emailTypes.${email.type}`)}
                      </span>
                    </dd>
                  ))}
                </div>
              )}
              {data.phones.length > 0 && (
                <div>
                  <dt className="text-sm text-muted">{t('contacts.card.phones')}</dt>
                  {data.phones.map((phone, i) => (
                    <dd key={i} className="flex flex-wrap gap-2">
                      <a href={telHref(phone.value)} className="text-accent underline">
                        {phone.value}
                      </a>
                      <span className="text-sm text-muted">
                        {t(`contacts.phoneTypes.${phone.type}`)}
                      </span>
                    </dd>
                  ))}
                </div>
              )}
              {data.address !== undefined && addressLines(data.address).length > 0 && (
                <div>
                  <dt className="text-sm text-muted">{t('contacts.card.address')}</dt>
                  <dd className="break-words whitespace-pre-line">
                    {addressLines(data.address).join('\n')}
                  </dd>
                </div>
              )}
              {data.organization !== undefined && (
                <div>
                  <dt className="text-sm text-muted">{t('contacts.card.organization')}</dt>
                  <dd className="break-words">{data.organization}</dd>
                </div>
              )}
              {data.note !== undefined && (
                <div>
                  <dt className="text-sm text-muted">{t('contacts.card.note')}</dt>
                  <dd className="break-words whitespace-pre-wrap">{data.note}</dd>
                </div>
              )}
            </dl>
          </>
        )}
      </div>
      {editing && data !== undefined && (
        <ContactForm
          contact={data}
          addressBookId={data.addressBookId}
          onClose={() => {
            setEditing(false);
          }}
          onSaved={() => {
            announce(t('contacts.announce.saved'));
          }}
        />
      )}
      {deleting && data !== undefined && (
        <Dialog
          open
          title={t('contacts.card.confirmTitle', { name: data.name.full })}
          onClose={() => {
            setDeleting(false);
          }}
        >
          <p className="mb-4">{t('contacts.card.confirmText')}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setDeleting(false);
              }}
            >
              {t('contacts.card.cancel')}
            </Button>
            <Button variant="danger" onClick={() => void remove()}>
              {t('contacts.card.delete')}
            </Button>
          </div>
        </Dialog>
      )}
    </ShellLayout>
  );
}
