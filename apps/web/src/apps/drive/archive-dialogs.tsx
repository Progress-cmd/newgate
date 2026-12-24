// Mots de passe d'archives (D-114) : en créer une, en ouvrir une. Un mot de passe ne vit que dans le dialogue, le
// temps de la demande ; il n'est ni gardé, ni proposé au gestionnaire de mots de passe comme celui de NewGate.
import { Alert, Button, Dialog } from '@newgate/ui';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { problemMessage } from '../../lib/problems.ts';

/** Longueurs admises par le serveur (modules/drive/src/application/archive-jobs.ts). */
const MIN_LENGTH = 12;
const MAX_LENGTH = 256;

interface FormProps {
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null | undefined;
}

function PasswordField({
  label,
  value,
  shown,
  onChange,
  help,
  error = null,
  focused = false,
  ref,
}: {
  label: string;
  value: string;
  shown: boolean;
  onChange: (value: string) => void;
  help?: string;
  error?: ReactNode;
  /** Reçoit le focus à l'ouverture. */
  focused?: boolean;
  ref: React.Ref<HTMLInputElement>;
}) {
  const id = useId();
  const described = [
    ...(help === undefined ? [] : [`${id}-help`]),
    ...(error === null ? [] : [`${id}-error`]),
  ].join(' ');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        ref={ref}
        id={id}
        type={shown ? 'text' : 'password'}
        value={value}
        maxLength={MAX_LENGTH}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        {...(focused ? { 'data-autofocus': '' } : {})}
        aria-invalid={error === null ? undefined : true}
        aria-describedby={described === '' ? undefined : described}
        className="rounded-md border border-border bg-bg px-3 py-2 text-text"
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
      {help !== undefined && (
        <p id={`${id}-help`} className="text-sm text-muted">
          {help}
        </p>
      )}
      {error !== null && (
        <div id={`${id}-error`}>
          <Alert tone="error">{error}</Alert>
        </div>
      )}
    </div>
  );
}

function Checkbox({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex min-h-6 items-start gap-2">
      <input
        type="checkbox"
        checked={checked}
        className="mt-1 size-4 shrink-0 accent-accent"
        onChange={(e) => {
          onChange(e.target.checked);
        }}
      />
      <span>{children}</span>
    </label>
  );
}

function Buttons({ busy, label, onClose }: { busy: boolean; label: string; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="secondary" disabled={busy} onClick={onClose}>
        {t('common.dialog.cancel')}
      </Button>
      <Button type="submit" disabled={busy}>
        {label}
      </Button>
    </div>
  );
}

/** Crée une archive chiffrée ; `onSubmit` rejette : le dialogue reste, avec la raison. */
export function ProtectDialog({
  names,
  onSubmit,
  onClose,
  returnFocusTo,
}: FormProps & {
  names: readonly string[];
  onSubmit: (options: { password: string; trashOriginals?: boolean }) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [shown, setShown] = useState(false);
  const [trashOriginals, setTrashOriginals] = useState(false);
  const [wrong, setWrong] = useState<'short' | 'different' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const [name] = names;

  const submit = async () => {
    if (busy) return;
    setError(null);
    const found =
      password.length < MIN_LENGTH ? 'short' : password !== repeated ? 'different' : null;
    setWrong(found);
    if (found !== null) {
      (found === 'short' ? first : second).current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ password, ...(trashOriginals ? { trashOriginals } : {}) });
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={t('drive.protect.title')}
      dismissible={!busy}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="[overflow-wrap:anywhere]">
          {names.length === 1
            ? t('drive.protect.introOne', { name })
            : t('drive.protect.introMany', { count: names.length })}
        </p>
        <PasswordField
          ref={first}
          focused
          label={t('drive.protect.password')}
          help={t('drive.protect.length')}
          value={password}
          shown={shown}
          error={wrong === 'short' ? t('drive.protect.tooShort') : null}
          onChange={setPassword}
        />
        <PasswordField
          ref={second}
          label={t('drive.protect.repeat')}
          value={repeated}
          shown={shown}
          error={wrong === 'different' ? t('drive.protect.different') : null}
          onChange={setRepeated}
        />
        <Checkbox checked={shown} onChange={setShown}>
          {t('drive.protect.show')}
        </Checkbox>
        <ul className="list-disc ps-5 text-sm text-muted">
          <li className="font-medium text-text">{t('drive.protect.lost')}</li>
          <li>{t('drive.protect.namesVisible')}</li>
          <li>{t('drive.protect.original', { count: names.length })}</li>
        </ul>
        <Checkbox checked={trashOriginals} onChange={setTrashOriginals}>
          {t('drive.protect.trash', { count: names.length })}
        </Checkbox>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <Buttons busy={busy} label={t('drive.protect.submit')} onClose={onClose} />
      </form>
    </Dialog>
  );
}

/** Demande le mot de passe d'une archive à extraire. */
export function ArchivePasswordDialog({
  name,
  refused,
  onSubmit,
  onClose,
  returnFocusTo,
}: FormProps & {
  name: string;
  /** Le précédent n'ouvrait pas l'archive. */
  refused: boolean;
  onSubmit: (password: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [shown, setShown] = useState(false);
  const [wrong, setWrong] = useState(refused);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (busy) return;
    if (password === '') {
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setWrong(false);
    try {
      await onSubmit(password);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={t('drive.jobs.password.title')}
      dismissible={!busy}
      onClose={onClose}
      {...(returnFocusTo === undefined ? {} : { returnFocusTo })}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="[overflow-wrap:anywhere]">{t('drive.jobs.password.intro', { name })}</p>
        <PasswordField
          ref={field}
          focused
          label={t('drive.protect.password')}
          value={password}
          shown={shown}
          error={wrong ? t('drive.jobs.password.wrong') : null}
          onChange={setPassword}
        />
        <Checkbox checked={shown} onChange={setShown}>
          {t('drive.protect.show')}
        </Checkbox>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <Buttons busy={busy} label={t('drive.jobs.password.submit')} onClose={onClose} />
      </form>
    </Dialog>
  );
}
