// Mots de passe d'archives et de documents (D-114, D-115) : en poser un, en ouvrir un. Un mot de passe ne vit que dans le dialogue, le
// temps de la demande ; il n'est ni gardé, ni proposé au gestionnaire de mots de passe comme celui de NewGate.
import { Alert, Button, Dialog } from '@newgate/ui';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DriveNode } from '../../lib/api.ts';
import { formatBytes } from '../../lib/format.ts';
import { problemMessage } from '../../lib/problems.ts';
import { extensionOf } from './editable.ts';
import { insideRefusal, MAX_DOCUMENT_PASSWORD_BYTES } from './protectable.ts';

/** Longueurs admises par le serveur (modules/drive/src/application/archive-jobs.ts). */
const MIN_LENGTH = 12;
const MAX_LENGTH = 256;
/** Dite arrondie sous celle du serveur (25 Mio). */
const MAX_INSIDE_BYTES = 25_000_000;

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

function Choice({
  group,
  checked,
  onChoose,
  label,
  help,
}: {
  group: string;
  checked: boolean;
  onChoose: () => void;
  label: string;
  help: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        type="radio"
        id={id}
        name={group}
        checked={checked}
        aria-describedby={`${id}-help`}
        className="mt-1 size-4 shrink-0 accent-accent"
        onChange={onChoose}
      />
      <div>
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
        <p id={`${id}-help`} className="text-sm text-muted">
          {help}
        </p>
      </div>
    </div>
  );
}

/**
 * Crée une copie qui demande un mot de passe : dans le fichier lui-même quand il s'y prête (D-115), ou une archive
 * chiffrée. `onSubmit` rejette : le dialogue reste, avec la raison.
 */
export function ProtectDialog({
  nodes,
  onSubmit,
  onClose,
  returnFocusTo,
}: FormProps & {
  nodes: readonly DriveNode[];
  /** `inside` : le document qui portera le mot de passe ; nul pour une archive. */
  onSubmit: (
    inside: DriveNode | null,
    options: { password: string; trashOriginals?: boolean },
  ) => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [node] = nodes;
  const refusal = insideRefusal(nodes);
  const [zip, setZip] = useState(refusal !== null);
  const group = useId();
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [shown, setShown] = useState(false);
  const [trashOriginals, setTrashOriginals] = useState(false);
  const [wrong, setWrong] = useState<'short' | 'long' | 'different' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (busy) return;
    setError(null);
    const bytes = new TextEncoder().encode(password.normalize('NFC')).length;
    const found =
      password.length < MIN_LENGTH
        ? 'short'
        : !zip && bytes > MAX_DOCUMENT_PASSWORD_BYTES
          ? 'long'
          : password !== repeated
            ? 'different'
            : null;
    setWrong(found);
    if (found !== null) {
      (found === 'different' ? second : first).current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onSubmit(zip ? null : (node ?? null), {
        password,
        ...(trashOriginals ? { trashOriginals } : {}),
      });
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
          {refusal === null
            ? t('drive.protect.introInside', { name: node?.name })
            : nodes.length === 1
              ? t('drive.protect.introOne', { name: node?.name })
              : t('drive.protect.introMany', { count: nodes.length })}
        </p>
        {refusal === null ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-2 font-medium">{t('drive.protect.where')}</legend>
            {[false, true].map((archive) => (
              <Choice
                key={String(archive)}
                group={group}
                checked={zip === archive}
                onChoose={() => {
                  setZip(archive);
                  setWrong(null);
                }}
                label={t(archive ? 'drive.protect.zip' : 'drive.protect.inside')}
                help={t(archive ? 'drive.protect.zipHelp' : 'drive.protect.insideHelp')}
              />
            ))}
          </fieldset>
        ) : (
          <p className="text-sm text-muted">
            {t(`drive.protect.zipOnly.${refusal}`, {
              size: formatBytes(MAX_INSIDE_BYTES, i18n.language),
            })}
          </p>
        )}
        <PasswordField
          ref={first}
          focused
          label={t('drive.protect.password')}
          help={t('drive.protect.length')}
          value={password}
          shown={shown}
          error={
            wrong === 'short'
              ? t('drive.protect.tooShort')
              : wrong === 'long'
                ? t('drive.protect.tooLong')
                : null
          }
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
          <li className="font-medium text-text">
            {t(zip ? 'drive.protect.lost' : 'drive.protect.lostInside')}
          </li>
          <li>
            {t(
              zip
                ? 'drive.protect.namesVisible'
                : extensionOf(node?.name ?? '') === 'pdf'
                  ? 'drive.protect.previewAsks'
                  : 'drive.protect.closedHere',
            )}
          </li>
          <li>{t('drive.protect.original', { count: nodes.length })}</li>
        </ul>
        <Checkbox checked={trashOriginals} onChange={setTrashOriginals}>
          {t('drive.protect.trash', { count: nodes.length })}
        </Checkbox>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <Buttons
          busy={busy}
          label={t(zip ? 'drive.protect.submit' : 'drive.protect.submitInside')}
          onClose={onClose}
        />
      </form>
    </Dialog>
  );
}

/** Demande le mot de passe d'une archive à extraire, ou d'un document à déprotéger. */
export function OpenPasswordDialog({
  kind,
  name,
  refused,
  onSubmit,
  onClose,
  returnFocusTo,
}: FormProps & {
  kind: 'archive' | 'document';
  name: string;
  /** Le précédent ne l'ouvrait pas. */
  refused: boolean;
  onSubmit: (password: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const text = kind === 'archive' ? 'drive.jobs.password' : 'drive.unprotect';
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
      title={t(`${text}.title`)}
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
        <p className="[overflow-wrap:anywhere]">{t(`${text}.intro`, { name })}</p>
        <PasswordField
          ref={field}
          focused
          label={t('drive.protect.password')}
          value={password}
          shown={shown}
          error={wrong ? t(`${text}.wrong`) : null}
          onChange={setPassword}
        />
        <Checkbox checked={shown} onChange={setShown}>
          {t('drive.protect.show')}
        </Checkbox>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <Buttons busy={busy} label={t(`${text}.submit`)} onClose={onClose} />
      </form>
    </Dialog>
  );
}
