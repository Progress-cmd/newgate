import { Alert, Button, Icon, Spinner, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Contact } from '../../lib/api.ts';
import { isWriting } from '../../lib/is-typing.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { Avatar } from './avatar.tsx';
import { formatBirthday } from './birthday.ts';
import { ContactForm } from './contact-form.tsx';
import { telHref } from './phone.ts';
import { useContact, useContactPhoto } from './queries.ts';

/** Une adresse importée ne doit pas ajouter de champs au message (`?bcc=`). */
const mailtoHref = (email: string) => `mailto:${encodeURIComponent(email).replaceAll('%40', '@')}`;

/** Seule une adresse web s'ouvre : `javascript:` ou `file:` restent du texte. */
const isWebsite = (value: string) => /^https?:\/\//i.test(value) && URL.canParse(value);

function addressLines(address: Contact['addresses'][number]): string[] {
  return [
    address.box,
    address.extra,
    address.street,
    [address.postcode, address.locality].filter(Boolean).join(' '),
    address.region,
    address.country,
  ].filter((line): line is string => line !== undefined && line !== '');
}

/** Fiche d'un contact, à côté de la liste ou à sa place : tout est du texte, aucune ressource distante. */
export function ContactCard({
  contactId,
  beside,
  onRead,
  onClose,
  onDelete,
  onExport,
}: {
  contactId: string;
  /** La liste est visible à côté. */
  beside: boolean;
  /** La fiche est lue : la page peut agir dessus. */
  onRead: (contact: Contact) => void;
  onClose: () => void;
  onDelete: (contact: Contact) => void;
  onExport: (contact: Contact) => void;
}) {
  const { t, i18n } = useTranslation();
  const { config } = useServices();
  const announce = useAnnounce();
  const contact = useContact(contactId);
  const photo = useContactPhoto(contact.data);
  const [editing, setEditing] = useState(false);
  const data = contact.data;

  const tell = useEffectEvent((read: Contact) => {
    onRead(read);
  });
  useEffect(() => {
    if (data !== undefined) tell(data);
  }, [data]);
  const heading = useRef<HTMLHeadingElement>(null);
  const settled = !contact.isPending;
  useEffect(() => {
    if (settled && !isWriting()) heading.current?.focus();
  }, [settled]);

  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      announce(t('contacts.card.copied'));
      setCopied(value);
    } catch {
      announce(t('contacts.card.notCopied'));
    }
  };
  const [copied, setCopied] = useState<string | null>(null);
  const copyButton = (value: string) => (
    <button
      type="button"
      title={t('contacts.card.copy')}
      className="inline-flex size-9 items-center justify-center rounded-md text-muted hover:bg-surface pointer-coarse:size-11"
      onClick={() => void copy(value)}
    >
      <Icon name="copy" size={18} />
      <VisuallyHidden>{t('contacts.card.copyNamed', { value })}</VisuallyHidden>
    </button>
  );
  const emailLink = 'inline-block min-h-6 break-all text-accent underline';

  return (
    <div className="flex min-w-0 flex-col gap-4 max-sm:gap-5">
      <Link
        to="/contacts"
        className="inline-flex min-h-11 items-center self-start text-accent underline lg:min-h-6 lg:self-end lg:text-sm"
        onClick={(e) => {
          if (e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          onClose();
        }}
      >
        {t(beside ? 'contacts.card.close' : 'contacts.back')}
      </Link>
      {data === undefined && (
        <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">
          {t('contacts.card.pane')}
        </h1>
      )}
      {contact.isPending && <Spinner label={t('app.loading')} />}
      {contact.isError && <Alert tone="error">{problemMessage(t, contact.error)}</Alert>}
      {data !== undefined && (
        <>
          <div className="flex items-center gap-4">
            <Avatar name={data.name.full} photo={photo.url} />
            <h1
              ref={heading}
              tabIndex={-1}
              className="min-w-0 text-xl font-semibold outline-none [overflow-wrap:anywhere]"
            >
              <bdi>{data.name.full}</bdi>
            </h1>
          </div>
          <div
            role="group"
            aria-label={t('contacts.card.actions')}
            className="flex flex-wrap gap-2"
          >
            <Button
              onClick={() => {
                setEditing(true);
              }}
            >
              {t('contacts.card.edit')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                onExport(data);
              }}
            >
              {t('contacts.export')}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                onDelete(data);
              }}
            >
              {t('contacts.card.delete')}
            </Button>
          </div>
          {data.remotePhoto === true && (
            <p className="text-sm text-muted">{t('contacts.card.remotePhoto')}</p>
          )}
          {photo.failed && (
            <p className="text-sm text-muted">{t('contacts.card.photoUnavailable')}</p>
          )}
          <dl className="flex flex-col gap-4 max-sm:gap-6 max-sm:pt-2">
            {data.emails.length > 0 && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.emails')}</dt>
                {data.emails.map((email, i) => (
                  <dd key={i} className="flex flex-wrap items-center gap-x-2">
                    {config.webmail ? (
                      // L'adresse passe par l'état de l'historique, pas par celle de la page.
                      <Link
                        to="/mail/compose"
                        state={{ mailTo: [{ name: data.name.full, email: email.value }] }}
                        className={emailLink}
                      >
                        {email.value}
                      </Link>
                    ) : (
                      <a href={mailtoHref(email.value)} className={emailLink}>
                        {email.value}
                      </a>
                    )}
                    <span className="text-sm text-muted">
                      {t(`contacts.emailTypes.${email.type}`)}
                    </span>
                    {copyButton(email.value)}
                  </dd>
                ))}
              </div>
            )}
            {data.phones.length > 0 && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.phones')}</dt>
                {data.phones.map((phone, i) => (
                  <dd key={i} className="flex flex-wrap items-center gap-x-2">
                    <a
                      href={telHref(phone.value)}
                      className="inline-block min-h-6 text-accent underline"
                    >
                      {phone.value}
                    </a>
                    <span className="text-sm text-muted">
                      {t(`contacts.phoneTypes.${phone.type}`)}
                    </span>
                    {copyButton(phone.value)}
                  </dd>
                ))}
              </div>
            )}
            {data.addresses.length > 0 && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.address')}</dt>
                {data.addresses.map((address, i) => {
                  const lines = addressLines(address);
                  return (
                    <dd key={address.key ?? i} className="flex flex-wrap items-center gap-x-2 py-1">
                      <span className="min-w-0 break-words whitespace-pre-line">
                        {lines.join('\n')}
                      </span>
                      <span className="text-sm text-muted">
                        {t(`contacts.addressTypes.${address.type}`)}
                      </span>
                      {copyButton(lines.join(', '))}
                    </dd>
                  );
                })}
              </div>
            )}
            {(['nickname', 'organization', 'title'] as const).map(
              (field) =>
                data[field] !== undefined && (
                  <div key={field}>
                    <dt className="text-sm text-muted max-sm:mb-1">
                      {t(`contacts.card.${field}`)}
                    </dt>
                    <dd className="break-words">{data[field]}</dd>
                  </div>
                ),
            )}
            {data.groups.length > 0 && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.groups.title')}</dt>
                {data.groups.map((group) => (
                  <dd
                    key={group}
                    className="me-2 mb-1 inline-block max-w-full rounded-full bg-tint px-3 py-1 text-sm [overflow-wrap:anywhere]"
                  >
                    {group}
                  </dd>
                ))}
              </div>
            )}
            {data.birthday !== undefined && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.birthday')}</dt>
                <dd>{formatBirthday(data.birthday, i18n.language)}</dd>
              </div>
            )}
            {data.websites.length > 0 && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.websites')}</dt>
                {data.websites.map((site, i) => (
                  <dd key={i} className="py-1">
                    {isWebsite(site) ? (
                      <a
                        href={site}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={emailLink}
                      >
                        {site}
                        <VisuallyHidden> {t('contacts.card.newTab')}</VisuallyHidden>
                      </a>
                    ) : (
                      <span className="break-all">{site}</span>
                    )}
                  </dd>
                ))}
              </div>
            )}
            {data.note !== undefined && (
              <div>
                <dt className="text-sm text-muted max-sm:mb-1">{t('contacts.card.note')}</dt>
                <dd className="break-words whitespace-pre-wrap">{data.note}</dd>
              </div>
            )}
          </dl>
          {copied !== null && <p className="text-sm text-muted">{t('contacts.card.copied')}</p>}
        </>
      )}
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
    </div>
  );
}
