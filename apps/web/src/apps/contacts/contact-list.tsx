import { Alert, Button, Spinner, VisuallyHidden } from '@newgate/ui';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ImportDialog } from '../../shell/import-dialog.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { ContactForm } from './contact-form.tsx';
import { useAddressBooks, useContactList, useRefreshContacts } from './queries.ts';

/** Attente après la frappe avant de chercher. */
const SEARCH_DELAY_MS = 250;

export function ContactList({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshContacts();
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(typed.trim());
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [typed]);
  const books = useAddressBooks();
  const contacts = useContactList(query);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const searchId = useId();
  const online = useOnline();
  const items = contacts.data?.pages.flatMap((page) => page.items) ?? [];
  const defaultBook = (books.data?.find((b) => b.isDefault) ?? books.data?.[0])?.id;

  return (
    <ShellLayout user={user} title={t('contacts.title')}>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{t('contacts.title')}</h1>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              aria-label={t('contacts.import.title')}
              onClick={() => {
                setImporting(true);
              }}
            >
              {t('contacts.import.open')}
            </Button>
            <Button
              disabled={books.data === undefined}
              onClick={() => {
                setCreating(true);
              }}
            >
              {t('contacts.new')}
            </Button>
          </div>
        </div>
        <div role="search" className="flex flex-col gap-1">
          <label htmlFor={searchId} className="font-medium">
            {t('contacts.search')}
          </label>
          <input
            id={searchId}
            type="search"
            value={typed}
            autoComplete="off"
            className="rounded-md border border-border bg-bg px-3 py-2 text-text"
            onChange={(e) => {
              setTyped(e.target.value);
            }}
          />
        </div>
        {!online && <Alert tone="info">{t('contacts.offline')}</Alert>}
        {contacts.isError && <Alert tone="error">{problemMessage(t, contacts.error)}</Alert>}
        {contacts.isPending && <Spinner label={t('app.loading')} />}
        {/* Résultat de la recherche annoncé sans déplacer le focus (WCAG 4.1.3). */}
        <div role="status">
          {contacts.data !== undefined &&
            (items.length === 0 ? (
              <p className="text-muted">
                {query === '' ? t('contacts.empty') : t('contacts.noMatch')}
              </p>
            ) : (
              query !== '' && (
                <VisuallyHidden>{t('contacts.found', { count: items.length })}</VisuallyHidden>
              )
            ))}
        </div>
        {items.length > 0 && (
          <ul
            aria-label={t('contacts.list')}
            className="flex flex-col divide-y divide-border rounded-md border border-border"
          >
            {items.map((contact) => (
              <li key={contact.id}>
                <Link
                  to="/contacts/$contactId"
                  params={{ contactId: contact.id }}
                  className="flex min-w-0 flex-col px-4 py-3 hover:bg-surface"
                >
                  <span className="font-medium break-words">{contact.name.full}</span>
                  {contact.emails[0] !== undefined && (
                    <span className="truncate text-sm text-muted">{contact.emails[0].value}</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {contacts.hasNextPage && (
          <Button
            variant="secondary"
            className="self-center"
            disabled={contacts.isFetchingNextPage}
            onClick={() => void contacts.fetchNextPage()}
          >
            {t('contacts.more')}
          </Button>
        )}
      </div>
      {creating && (
        <ContactForm
          contact={null}
          addressBookId={defaultBook}
          onClose={() => {
            setCreating(false);
          }}
          onSaved={() => undefined}
        />
      )}
      {importing && books.data !== undefined && (
        <ImportDialog
          ns="contacts.import"
          accept=".vcf,text/vcard,text/x-vcard"
          reasons={['photoTooLarge']}
          targets={books.data}
          run={(file, addressBookId) => api.importContacts(file, addressBookId)}
          onImported={refresh}
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
    </ShellLayout>
  );
}
