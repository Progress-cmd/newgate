// « Adresses et redirections » (D-105) : ses adresses, en créer, en retirer, les faire suivre.
import { Alert, Button, Dialog, Icon, useAnnounce } from '@newgate/ui';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailRedirect, OwnAddress, RedirectRequest } from '../../lib/api.ts';
import type { AuthUser } from '../../lib/auth.ts';
import { problemMessage } from '../../lib/problems.ts';
import { takeResumedRedirect } from '../../lib/reauth.ts';
import { useServices } from '../../lib/services.ts';
import { browserStorage } from '../../lib/storage.ts';
import { ConfirmDialog } from '../../shell/confirm-dialog.tsx';
import { MailLayout } from './mail-layout.tsx';
import { useOwnAddresses, useRefreshAddresses } from './queries.ts';
import { RedirectCodeDialog, RedirectDialog } from './redirect-dialog.tsx';
import { Loading, PageHeading } from './screen.tsx';
import { SignatureDialog } from './signature-dialog.tsx';

type Asked =
  | { kind: 'add' }
  | { kind: 'retire' | 'stop' | 'signature'; item: OwnAddress }
  | { kind: 'redirect'; item: OwnAddress; initial?: RedirectRequest }
  | { kind: 'code'; address: string; redirect: MailRedirect }
  | null;

function RowButton({
  label,
  name,
  busy,
  onClick,
}: {
  label: string;
  /** Nom complet pour un lecteur d'écran : l'adresse y figure. */
  name: string;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <Button variant="secondary" aria-label={name} aria-disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );
}

export function AddressesContent({ user }: { user: AuthUser }) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const refresh = useRefreshAddresses();
  const addresses = useOwnAddresses();
  const [asked, setAsked] = useState<Asked>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const resumed = useRef(false);
  const items = addresses.data?.items;
  const open = (addresses.data?.domains.length ?? 0) > 0;
  const primary = items?.find(({ state }) => state === 'active')?.address;
  const close = () => {
    setAsked(null);
  };
  /** Premier bouton de l'adresse : ceux d'une ligne changent avec son état. */
  const buttonOf = (address: string) =>
    list.current?.querySelector<HTMLElement>(`[data-address="${CSS.escape(address)}"] button`) ??
    add.current ??
    title.current;

  // Retour de Keycloak : le formulaire se rouvre, rempli ; rien ne part sans la personne.
  useEffect(() => {
    if (items === undefined || resumed.current) return;
    resumed.current = true;
    const pending = takeResumedRedirect(browserStorage('sessionStorage'));
    const item = items.find(({ address }) => address === pending?.address);
    if (pending !== null && item !== undefined) {
      // Hors du rendu de l'effet.
      void Promise.resolve().then(() => {
        setAsked({ kind: 'redirect', item, initial: pending });
      });
    }
  }, [items]);

  /** Action d'un bouton : l'erreur se dit en haut de la liste, relue dans tous les cas. */
  const run = async (action: () => Promise<void>, done: string, address: string) => {
    if (busy) return;
    close();
    setBusy(true);
    setError(null);
    try {
      await action();
      announce(done);
    } catch (caught) {
      setError(caught);
    }
    await refresh();
    setBusy(false);
    if (document.activeElement === document.body) buttonOf(address)?.focus();
  };

  const rowOf = (item: OwnAddress) => {
    const { address, id, state, redirect } = item;
    const named = (key: string) => t(`mail.addresses.${key}`, { address });
    const about = [
      ...(address === primary ? [t('mail.addresses.primary')] : []),
      ...(id === null ? [t('mail.addresses.managed')] : []),
      ...(state === 'pending' ? [t('mail.addresses.pendingAddress')] : []),
      ...(state === 'retired' ? [t('mail.addresses.retiredState')] : []),
    ];
    const ask = (next: Asked) => () => {
      if (!busy) setAsked(next);
    };
    return (
      <li key={address} data-address={address} className="flex flex-col gap-3 px-4 py-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-col">
            <h3 className="font-semibold [overflow-wrap:anywhere]">{address}</h3>
            {about.length > 0 && <p className="text-sm text-muted">{about.join(' · ')}</p>}
          </div>
          {id !== null && state !== 'retired' && (
            <RowButton
              label={t('mail.addresses.retire')}
              name={named('retireNamed')}
              busy={busy}
              onClick={ask({ kind: 'retire', item })}
            />
          )}
          {state === 'retired' && open && (
            <RowButton
              label={t('mail.addresses.takeBack')}
              name={named('takeBackNamed')}
              busy={busy}
              onClick={() =>
                void run(() => api.createOwnAddress(address), named('created'), address)
              }
            />
          )}
        </div>
        {state === 'active' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">
              {redirect === null ? (
                <span className="text-muted">{t('mail.addresses.redirect.none')}</span>
              ) : redirect.state === 'pending' ? (
                t('mail.addresses.redirect.pending', redirect)
              ) : (
                <>
                  {t('mail.addresses.redirect.active', redirect)}
                  {' · '}
                  {t(`mail.addresses.redirect.${redirect.keepCopy ? 'keeps' : 'trashes'}`)}
                </>
              )}
            </p>
            <div className="flex flex-wrap gap-2">
              <RowButton
                label={t('mail.addresses.signature.action')}
                name={named('signature.named')}
                busy={busy}
                onClick={ask({ kind: 'signature', item })}
              />
              {redirect === null && open && (
                <RowButton
                  label={t('mail.addresses.redirect.start')}
                  name={named('redirect.startNamed')}
                  busy={busy}
                  onClick={ask({ kind: 'redirect', item })}
                />
              )}
              {redirect?.state === 'pending' && (
                <>
                  <RowButton
                    label={t('mail.addresses.redirect.enter')}
                    name={named('redirect.enterNamed')}
                    busy={busy}
                    onClick={ask({ kind: 'code', address, redirect })}
                  />
                  <RowButton
                    label={t('mail.addresses.redirect.cancel')}
                    name={named('redirect.cancelNamed')}
                    busy={busy}
                    onClick={() =>
                      void run(
                        () => api.stopRedirect(redirect.id),
                        t('mail.addresses.redirect.cancelled'),
                        address,
                      )
                    }
                  />
                </>
              )}
              {redirect?.state === 'active' && (
                <>
                  {open && (
                    <RowButton
                      label={t('mail.addresses.redirect.edit')}
                      name={named('redirect.editNamed')}
                      busy={busy}
                      onClick={ask({ kind: 'redirect', item })}
                    />
                  )}
                  <RowButton
                    label={t('mail.addresses.redirect.stop')}
                    name={named('redirect.stopNamed')}
                    busy={busy}
                    onClick={ask({ kind: 'stop', item })}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </li>
    );
  };

  return (
    <MailLayout
      user={user}
      title={t('mail.addresses.title')}
      // Au téléphone, « Nouveau message » couvrirait les boutons des adresses.
      reading
    >
      <div className="flex max-w-3xl flex-col gap-6">
        <div className="flex flex-col gap-2">
          <PageHeading>{t('mail.addresses.title')}</PageHeading>
          <p>{t('mail.addresses.intro')}</p>
        </div>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        {addresses.isPending && <Loading queries={[addresses]} />}
        {addresses.isError && <Alert tone="error">{problemMessage(t, addresses.error)}</Alert>}
        {items !== undefined && (
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div ref={title} tabIndex={-1} className="outline-none">
                <h2 className="text-lg font-medium">{t('mail.addresses.mine')}</h2>
              </div>
              {open && (
                <Button
                  ref={add}
                  onClick={() => {
                    setAsked({ kind: 'add' });
                  }}
                >
                  <Icon name="plus" />
                  {t('mail.addresses.add')}
                </Button>
              )}
            </div>
            {!open && <p className="text-muted">{t('mail.addresses.closed')}</p>}
            {items.length === 0 ? (
              <p className="text-muted">{t('mail.addresses.none')}</p>
            ) : (
              <ul
                ref={list}
                className="flex flex-col divide-y divide-border rounded-md border border-border"
              >
                {items.map(rowOf)}
              </ul>
            )}
          </section>
        )}
      </div>
      {asked?.kind === 'add' && (
        <AddDialog
          domains={addresses.data?.domains ?? []}
          returnFocusTo={() => add.current}
          onClose={close}
          onSubmit={async (address) => {
            await api.createOwnAddress(address);
            close();
            announce(t('mail.addresses.created', { address }));
            await refresh();
          }}
        />
      )}
      {asked?.kind === 'retire' && asked.item.id !== null && (
        <ConfirmDialog
          title={t('mail.addresses.retireTitle', asked.item)}
          text={t('mail.addresses.retireText')}
          action={t('mail.addresses.retire')}
          returnFocusTo={() => buttonOf(asked.item.address)}
          onClose={close}
          onConfirm={() => {
            const { id, address } = asked.item;
            void run(
              () => api.retireOwnAddress(id ?? ''),
              t('mail.addresses.retired', { address }),
              address,
            );
          }}
        />
      )}
      {asked?.kind === 'stop' && asked.item.redirect !== null && (
        <ConfirmDialog
          title={t('mail.addresses.redirect.stopTitle', asked.item)}
          text={t('mail.addresses.redirect.stopText', asked.item.redirect)}
          action={t('mail.addresses.redirect.stop')}
          returnFocusTo={() => buttonOf(asked.item.address)}
          onClose={close}
          onConfirm={() => {
            const { redirect, address } = asked.item;
            void run(
              () => api.stopRedirect(redirect?.id ?? ''),
              t('mail.addresses.redirect.stopped'),
              address,
            );
          }}
        />
      )}
      {asked?.kind === 'signature' && (
        <SignatureDialog
          address={asked.item.address}
          onClose={close}
          onSaved={({ html }) => {
            const { address } = asked.item;
            close();
            announce(
              t(`mail.addresses.signature.${html === null ? 'removed' : 'saved'}`, { address }),
            );
          }}
        />
      )}
      {asked?.kind === 'redirect' && (
        <RedirectDialog
          address={asked.item.address}
          initial={asked.initial}
          current={asked.item.redirect}
          returnFocusTo={() => buttonOf(asked.item.address)}
          onClose={close}
          onDone={(redirect) => {
            const { address } = asked.item;
            if (redirect.state === 'pending') setAsked({ kind: 'code', address, redirect });
            else {
              close();
              announce(t('mail.addresses.redirect.saved'));
            }
            void refresh();
          }}
        />
      )}
      {asked?.kind === 'code' && (
        <RedirectCodeDialog
          address={asked.address}
          asked={asked.redirect}
          returnFocusTo={() => buttonOf(asked.address)}
          onClose={close}
          onResent={(redirect) => {
            setAsked({ ...asked, redirect });
            void refresh();
          }}
          onDone={() => {
            const { address, redirect } = asked;
            close();
            announce(
              t('mail.addresses.redirect.started', { address, destination: redirect.destination }),
            );
            void refresh();
          }}
        />
      )}
    </MailLayout>
  );
}

function AddDialog({
  domains,
  onSubmit,
  onClose,
  returnFocusTo,
}: {
  domains: readonly string[];
  /** Rejette par une ApiError : le dialogue reste ouvert avec le message. */
  onSubmit: (address: string) => Promise<void>;
  onClose: () => void;
  returnFocusTo: () => HTMLElement | null;
}): ReactNode {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [domain, setDomain] = useState(domains[0] ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const [nameId, domainId, helpId, errorId] = [useId(), useId(), useId(), useId()];
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(`${name.trim().toLowerCase()}@${domain}`);
    } catch (caught) {
      setError(caught);
      setBusy(false);
      input.current?.focus();
    }
  };
  const field = 'min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <Dialog
      open
      dismissible={!busy}
      title={t('mail.addresses.add')}
      returnFocusTo={returnFocusTo}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={nameId} className="font-medium">
            {t('mail.addresses.name')}
          </label>
          <input
            ref={input}
            id={nameId}
            required
            maxLength={64}
            pattern="\s*[A-Za-z0-9._\-]+\s*"
            title={t('mail.addresses.nameHelp')}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-autofocus=""
            value={name}
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null ? helpId : `${helpId} ${errorId}`}
            className={field}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <p id={helpId} className="text-sm text-muted">
            {t('mail.addresses.nameHelp')}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={domainId} className="font-medium">
            {t('mail.addresses.domain')}
          </label>
          <select
            id={domainId}
            value={domain}
            className={field}
            onChange={(e) => {
              setDomain(e.target.value);
            }}
          >
            {domains.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </select>
        </div>
        {error !== null && (
          <div id={errorId}>
            <Alert tone="error">{problemMessage(t, error)}</Alert>
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            {t('common.dialog.cancel')}
          </Button>
          <Button type="submit" disabled={busy}>
            {t('mail.addresses.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
