import { Alert, Button, cx, Dialog } from '@newgate/ui';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { problemMessage } from '../lib/problems.ts';

export interface NameDialogProps {
  open: boolean;
  title: string;
  submitLabel: string;
  initial?: string;
  /** Présélection : le nom sans son extension (fichier) ou tout le nom (dossier). */
  select?: 'stem' | 'all';
  /** Rejette par une ApiError : le dialogue reste ouvert avec le message. */
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
  /** Aide sous le champ. */
  help?: string;
  maxLength?: number;
  returnFocusTo?: () => HTMLElement | null | undefined;
}

/** Saisie d'un nom (nouveau dossier, renommage), validée à l'envoi par le serveur. */
export function NameDialog(props: NameDialogProps) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={props.open}
      // Une demande partie doit pouvoir dire son échec ici.
      dismissible={!busy}
      title={props.title}
      onClose={props.onClose}
      {...(props.returnFocusTo === undefined ? {} : { returnFocusTo: props.returnFocusTo })}
    >
      <NameForm {...props} busy={busy} setBusy={setBusy} />
    </Dialog>
  );
}

function NameForm({
  submitLabel,
  initial = '',
  select,
  onSubmit,
  onClose,
  help,
  maxLength,
  busy,
  setBusy,
}: NameDialogProps & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const helpId = useId();
  const errorId = useId();

  const submit = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(value);
    } catch (caught) {
      setError(caught);
      setBusy(false);
      input.current?.focus();
    }
  };

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
      <div className="flex flex-col gap-1">
        <label htmlFor={inputId} className="font-medium">
          {t('common.dialog.name')}
        </label>
        <input
          ref={input}
          id={inputId}
          data-autofocus={select === 'stem' ? 'select-stem' : select === 'all' ? 'select-all' : ''}
          value={value}
          required
          maxLength={maxLength}
          // Un nom fait d'espaces n'en est pas un.
          pattern=".*\S.*"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={error === null ? undefined : true}
          aria-describedby={
            cx(help !== undefined && helpId, error !== null && errorId) || undefined
          }
          className="rounded-md border border-border bg-bg px-3 py-2 text-text"
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
        {help !== undefined && (
          <p id={helpId} className="text-sm text-muted">
            {help}
          </p>
        )}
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
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
