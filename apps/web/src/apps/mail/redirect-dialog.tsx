// Rediriger une adresse (D-105) : la destination, puis le code qu'elle a reçu.
import { Alert, Button, Dialog, useAnnounce } from '@newgate/ui';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type MailRedirect, type RedirectRequest } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { rememberReauth } from '../../lib/reauth.ts';
import { useServices } from '../../lib/services.ts';
import { browserStorage } from '../../lib/storage.ts';

const FIELD = 'min-w-0 rounded-md border border-border bg-bg px-3 py-2 text-text';
const needsSignIn = (error: unknown) =>
  error instanceof ApiError && error.type === '/problems/reauthentication-required';

/** Erreur d'un envoi ; une connexion trop ancienne propose de se reconnecter, puis de revenir ici. */
function Failure({ id, error, request }: { id: string; error: unknown; request: RedirectRequest }) {
  const { t } = useTranslation();
  const { auth } = useServices();
  if (error === null) return null;
  if (!needsSignIn(error)) {
    return (
      <div id={id}>
        <Alert tone="error">{problemMessage(t, error)}</Alert>
      </div>
    );
  }
  return (
    <div id={id} className="flex flex-col items-start gap-2">
      <Alert tone="info">{t('mail.addresses.redirect.reauth')}</Alert>
      <Button
        onClick={() => {
          rememberReauth(browserStorage('sessionStorage'), {
            returnTo: '/mail/addresses',
            redirect: request,
          });
          void auth.reauthenticate();
        }}
      >
        {t('mail.addresses.redirect.reauthContinue')}
      </Button>
    </div>
  );
}

interface CommonProps {
  returnFocusTo: () => HTMLElement | null | undefined;
  onClose: () => void;
}

/** Destination et copie. `current` : la redirection en place ou demandée, à modifier. */
export function RedirectDialog({
  address,
  initial,
  current,
  onDone,
  onClose,
  returnFocusTo,
}: CommonProps & {
  address: string;
  /** Saisie à reprendre après une reconnexion. */
  initial?: RedirectRequest | undefined;
  current: MailRedirect | null;
  onDone: (redirect: MailRedirect) => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const [destination, setDestination] = useState(
    initial?.destination ?? current?.destination ?? '',
  );
  const [keepCopy, setKeepCopy] = useState(initial?.keepCopy ?? current?.keepCopy ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const [fieldId, helpId, errorId, copyId, copyHelpId] = [
    useId(),
    useId(),
    useId(),
    useId(),
    useId(),
  ];
  const active = current?.state === 'active';
  const same = active && destination.trim().toLowerCase() === current.destination;
  const request = { address, destination: destination.trim(), keepCopy };

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onDone(await api.requestRedirect(request));
    } catch (caught) {
      setError(caught);
      setBusy(false);
      if (!needsSignIn(caught)) input.current?.focus();
    }
  };

  return (
    <Dialog
      open
      dismissible={!busy}
      title={t('mail.addresses.redirect.dialogTitle', { address })}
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
          <label htmlFor={fieldId} className="font-medium">
            {t('mail.addresses.redirect.destination')}
          </label>
          <input
            ref={input}
            id={fieldId}
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-autofocus=""
            value={destination}
            aria-invalid={error === null || needsSignIn(error) ? undefined : true}
            aria-describedby={error === null ? helpId : `${helpId} ${errorId}`}
            className={FIELD}
            onChange={(e) => {
              setDestination(e.target.value);
            }}
          />
          <p id={helpId} className="text-sm text-muted">
            {t(`mail.addresses.redirect.${active ? 'changes' : 'destinationHelp'}`)}
          </p>
        </div>
        <div className="flex flex-col">
          <label htmlFor={copyId} className="flex min-h-11 items-center gap-2 font-medium">
            <input
              id={copyId}
              type="checkbox"
              checked={keepCopy}
              aria-describedby={copyHelpId}
              className="size-5 accent-accent"
              onChange={(e) => {
                setKeepCopy(e.target.checked);
              }}
            />
            {t('mail.addresses.redirect.keepCopy')}
          </label>
          <p id={copyHelpId} className="text-sm text-muted">
            {t('mail.addresses.redirect.keepCopyHelp')}
          </p>
        </div>
        <p className="text-sm text-muted">{t('mail.addresses.redirect.spam')}</p>
        <Failure id={errorId} error={error} request={request} />
        <Actions busy={busy} onClose={onClose}>
          {t(`mail.addresses.redirect.${same ? 'save' : 'send'}`)}
        </Actions>
      </form>
    </Dialog>
  );
}

function Actions({
  busy,
  leave,
  onClose,
  children,
}: {
  busy: boolean;
  /** Texte du bouton qui ferme ; « Annuler » par défaut. */
  leave?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy} onClick={onClose}>
        {leave ?? t('common.dialog.cancel')}
      </Button>
      <Button type="submit" disabled={busy}>
        {children}
      </Button>
    </div>
  );
}

/** Code reçu par la destination ; un nouveau code remplace la demande. */
export function RedirectCodeDialog({
  address,
  asked,
  onResent,
  onDone,
  onClose,
  returnFocusTo,
}: CommonProps & {
  address: string;
  asked: MailRedirect;
  onResent: (redirect: MailRedirect) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const announce = useAnnounce();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const [fieldId, errorId] = [useId(), useId()];
  const { destination, keepCopy } = asked;
  const request = { address, destination, keepCopy };

  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResent(false);
    try {
      await action();
    } catch (caught) {
      setError(caught);
      if (!needsSignIn(caught)) input.current?.focus();
    }
    setBusy(false);
  };

  return (
    <Dialog
      open
      dismissible={!busy}
      title={t('mail.addresses.redirect.codeTitle')}
      description={t('mail.addresses.redirect.codeText', { destination })}
      returnFocusTo={returnFocusTo}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api.confirmRedirect(asked.id, code.replace(/\s/g, ''));
            onDone();
          });
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={fieldId} className="font-medium">
            {t('mail.addresses.redirect.code')}
          </label>
          <input
            ref={input}
            id={fieldId}
            required
            inputMode="numeric"
            // Huit chiffres, avec les espaces d'un copier-coller.
            pattern="\s*(\d\s*){8}"
            autoComplete="one-time-code"
            data-autofocus=""
            value={code}
            aria-invalid={error === null || needsSignIn(error) ? undefined : true}
            aria-describedby={error === null ? undefined : errorId}
            className={`${FIELD} max-w-56 font-mono text-xl tracking-wider`}
            onChange={(e) => {
              setCode(e.target.value);
            }}
          />
        </div>
        <Failure id={errorId} error={error} request={request} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                onResent(await api.requestRedirect(request));
                setCode('');
                setResent(true);
                announce(t('mail.addresses.redirect.resent'));
                input.current?.focus();
              })
            }
          >
            {t('mail.addresses.redirect.resend')}
          </Button>
          {resent && (
            <span className="text-sm text-muted">{t('mail.addresses.redirect.resent')}</span>
          )}
        </div>
        <Actions busy={busy} leave={t('mail.addresses.redirect.later')} onClose={onClose}>
          {t('mail.addresses.redirect.confirm')}
        </Actions>
      </form>
    </Dialog>
  );
}
