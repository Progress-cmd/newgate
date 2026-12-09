// Page « Synchronisation » : serveur et identifiant DAV, mots de passe d'application (secret montré une
// seule fois, D-62), instructions pour DAVx⁵, Thunderbird et iOS (US-2.1.10, US-2.1.11).
import { Alert, Button, Dialog, Spinner, useAnnounce } from '@newgate/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, type AppPassword, type CreatedAppPassword } from '../lib/api.ts';
import type { AuthUser } from '../lib/auth.ts';
import { problemMessage } from '../lib/problems.ts';
import { rememberReauth, takeResumedLabel } from '../lib/reauth.ts';
import { useServices } from '../lib/services.ts';
import { browserStorage } from '../lib/storage.ts';
import { RequireSession } from './require-session.tsx';
import { ShellLayout } from './shell-layout.tsx';

const syncKeys = {
  settings: ['sync', 'settings'] as const,
  passwords: ['sync', 'passwords'] as const,
};

const CLIENTS = [
  { key: 'davx', steps: 4 },
  { key: 'thunderbird', steps: 4 },
  { key: 'ios', steps: 3 },
] as const;

const LABEL_MAX = 64;

/** Durée pendant laquelle le bouton affiche « Copié ». */
const COPIED_MS = 2000;

function CopyButton({ value, label }: { value: string; label: string }) {
  const { t } = useTranslation();
  const announce = useAnnounce();
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, COPIED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          navigator.clipboard.writeText(value).then(
            () => {
              setFailed(false);
              setCopied(true);
              announce(t('sync.settings.copied'));
            },
            () => {
              setFailed(true);
            },
          );
        }}
      >
        {copied ? t('sync.settings.copied') : label}
      </Button>
      {failed && <Alert tone="error">{t('sync.settings.copyFailed')}</Alert>}
    </>
  );
}

/** Le secret par groupes de 4 caractères, pour le recopier à la main ; le texte reste d'un seul tenant. */
function groupsOf(secret: string): string[] {
  return secret.match(/.{1,4}/gu) ?? [];
}

function SecretPanel({
  created,
  label,
  onDone,
}: {
  created: CreatedAppPassword;
  label: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-3 rounded-md border-2 border-accent bg-surface p-4"
    >
      <h3 ref={heading} id={titleId} tabIndex={-1} className="font-semibold outline-none">
        {t('sync.secret.title', { label })}
      </h3>
      <p>{t('sync.secret.help')}</p>
      {/* Gros caractères à espacement fixe : le secret se recopie à la main sur un téléphone. */}
      <code className="block font-mono text-xl tracking-wider break-all select-all">
        {groupsOf(created.secret).map((group, i) => (
          <span key={i} className="me-2 inline-block">
            {group}
          </span>
        ))}
      </code>
      <div className="flex flex-wrap gap-2">
        <CopyButton value={created.secret} label={t('sync.secret.copy')} />
        <Button onClick={onDone}>{t('sync.secret.done')}</Button>
      </div>
    </section>
  );
}

function SyncContent({ user }: { user: AuthUser }) {
  const { t, i18n } = useTranslation();
  const { api, auth } = useServices();
  const queryClient = useQueryClient();
  const announce = useAnnounce();
  const settings = useQuery({ queryKey: syncKeys.settings, queryFn: () => api.getDavSettings() });
  const passwords = useQuery({
    queryKey: syncKeys.passwords,
    queryFn: () => api.listAppPasswords(),
  });
  const [label, setLabel] = useState('');
  const [missing, setMissing] = useState(false);
  // Le secret ne vit que dans cet état : il disparaît au rechargement et n'est jamais relu.
  const [created, setCreated] = useState<{ password: CreatedAppPassword; label: string } | null>(
    null,
  );
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<AppPassword | null>(null);
  // Création interrompue par une connexion trop ancienne : nom de l'appareil à reprendre.
  const [reauth, setReauth] = useState<string | null>(null);
  const revoked = useRef(false);
  const labelId = useId();
  const helpId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const resumed = useRef(false);
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' });

  const create = async (name: string) => {
    setBusy(true);
    setError(null);
    try {
      const password = await api.createAppPassword(name);
      setCreated({ password, label: name });
      setLabel('');
      await queryClient.invalidateQueries({ queryKey: syncKeys.passwords });
    } catch (caught) {
      if (caught instanceof ApiError && caught.type === '/problems/reauthentication-required') {
        // Connexion trop ancienne : prévenir avant d'envoyer la personne chez Keycloak.
        setReauth(name);
        return;
      }
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  // Retour de Keycloak après une reconnexion demandée par cette page : la création reprend.
  useEffect(() => {
    if (resumed.current) return;
    resumed.current = true;
    const pending = takeResumedLabel(browserStorage('sessionStorage'));
    // Hors du rendu de l'effet : la création met l'état à jour une fois la promesse lancée.
    if (pending !== null) void Promise.resolve(pending).then(create);
    // create ne change pas le sens de la reprise : une seule fois, au montage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const confirmIdentity = async (name: string) => {
    rememberReauth(browserStorage('sessionStorage'), { returnTo: '/sync', appPasswordLabel: name });
    await auth.reauthenticate();
  };

  const revoke = async (password: AppPassword) => {
    try {
      await api.revokeAppPassword(password.id);
      // La ligne disparaît : le focus revient sur le champ du nom de l'appareil.
      revoked.current = true;
      setRevoking(null);
      announce(t('sync.passwords.revoked', { label: password.label }));
      await queryClient.invalidateQueries({ queryKey: syncKeys.passwords });
    } catch (caught) {
      setRevoking(null);
      setError(caught);
    }
  };

  return (
    <ShellLayout user={user} title={t('sync.title')}>
      <div className="flex flex-col gap-8">
        <div className="flex flex-col gap-2">
          <h1 className="text-xl font-semibold">{t('sync.title')}</h1>
          <p>{t('sync.intro')}</p>
        </div>

        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">{t('sync.settings.title')}</h2>
          {settings.isError && <Alert tone="error">{problemMessage(t, settings.error)}</Alert>}
          {settings.isPending && <Spinner label={t('app.loading')} />}
          {settings.data !== undefined && (
            <dl className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <dt className="text-sm text-muted">{t('sync.settings.server')}</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  <code className="font-mono break-all">{settings.data.server}</code>
                  <CopyButton value={settings.data.server} label={t('sync.settings.copyServer')} />
                </dd>
              </div>
              <div className="flex flex-col gap-1">
                <dt className="text-sm text-muted">{t('sync.settings.username')}</dt>
                <dd className="flex flex-wrap items-center gap-2">
                  <code className="font-mono break-all">{settings.data.username}</code>
                  <CopyButton
                    value={settings.data.username}
                    label={t('sync.settings.copyUsername')}
                  />
                </dd>
              </div>
            </dl>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">{t('sync.passwords.title')}</h2>
          {created !== null && (
            <SecretPanel
              created={created.password}
              label={created.label}
              onDone={() => {
                setCreated(null);
                input.current?.focus();
              }}
            />
          )}
          <form
            className="flex flex-col gap-2"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (busy) return;
              if (label.trim() === '') {
                setMissing(true);
                input.current?.focus();
                return;
              }
              setMissing(false);
              void create(label.trim());
            }}
          >
            <label htmlFor={labelId} className="font-medium">
              {t('sync.passwords.label')}
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                ref={input}
                id={labelId}
                value={label}
                maxLength={LABEL_MAX}
                autoComplete="off"
                aria-invalid={missing ? true : undefined}
                aria-describedby={missing ? `${helpId} ${errorId}` : helpId}
                className="min-w-0 flex-1 rounded-md border border-border bg-bg px-3 py-2 text-text"
                onChange={(e) => {
                  setLabel(e.target.value);
                }}
              />
              <Button type="submit" disabled={busy}>
                {t('sync.passwords.create')}
              </Button>
            </div>
            <p id={helpId} className="text-sm text-muted">
              {t('sync.passwords.labelHelp')}
            </p>
            {missing && (
              <div id={errorId}>
                <Alert tone="error">{t('sync.passwords.labelMissing')}</Alert>
              </div>
            )}
          </form>
          {reauth !== null && (
            <div className="flex flex-col items-start gap-2">
              <Alert tone="info">{t('sync.passwords.reauth')}</Alert>
              <Button onClick={() => void confirmIdentity(reauth)}>
                {t('sync.passwords.reauthContinue')}
              </Button>
            </div>
          )}
          {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
          {passwords.isPending && <Spinner label={t('app.loading')} />}
          {passwords.isError && <Alert tone="error">{problemMessage(t, passwords.error)}</Alert>}
          {passwords.data?.length === 0 && (
            <p className="text-muted">{t('sync.passwords.empty')}</p>
          )}
          {passwords.data !== undefined && passwords.data.length > 0 && (
            <ul className="flex flex-col divide-y divide-border rounded-md border border-border">
              {passwords.data.map((password) => (
                <li
                  key={password.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="font-medium break-words">{password.label}</span>
                    <span className="text-sm text-muted">
                      {t('sync.passwords.createdAt', {
                        date: dates.format(new Date(password.createdAt)),
                      })}
                    </span>
                  </div>
                  <Button
                    variant="secondary"
                    aria-label={t('sync.passwords.revokeNamed', { label: password.label })}
                    onClick={() => {
                      revoked.current = false;
                      setRevoking(password);
                    }}
                  >
                    {t('sync.passwords.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-4">
          <h2 className="text-lg font-medium">{t('sync.help.title')}</h2>
          {CLIENTS.map((client) => (
            <div key={client.key} className="flex flex-col gap-2">
              <h3 className="font-semibold">{t(`sync.help.${client.key}.title`)}</h3>
              <ol className="list-decimal ps-6">
                {Array.from({ length: client.steps }, (_, i) => (
                  <li key={i}>{t(`sync.help.${client.key}.steps.step${String(i + 1)}`)}</li>
                ))}
              </ol>
            </div>
          ))}
        </section>
      </div>
      {revoking !== null && (
        <Dialog
          open
          title={t('sync.passwords.confirmTitle', { label: revoking.label })}
          returnFocusTo={() => (revoked.current ? input.current : null)}
          onClose={() => {
            setRevoking(null);
          }}
        >
          <div className="flex flex-col gap-4">
            <p>{t('sync.passwords.confirmText')}</p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => {
                  setRevoking(null);
                }}
              >
                {t('sync.passwords.cancel')}
              </Button>
              <Button variant="danger" onClick={() => void revoke(revoking)}>
                {t('sync.passwords.revoke')}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </ShellLayout>
  );
}

export function SyncPage() {
  return <RequireSession>{(user) => <SyncContent user={user} />}</RequireSession>;
}
