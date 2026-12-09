// Import d'un fichier (.ics, .vcf) : envoyé tel quel, bilan importés, déjà présents, refusés.
import { Alert, Button, Dialog } from '@newgate/ui';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ImportResult } from '../lib/api.ts';
import { problemMessage } from '../lib/problems.ts';

const isZip = (file: File) => /\.zip$/i.test(file.name) || /zip/i.test(file.type);

export interface ImportDialogProps {
  /**
   * Préfixe des textes (`calendar.import`, `contacts.import`) : title, file, help, target, submit,
   * close, noFile, zip, created, skipped, failed, failure, reasons.*.
   */
  ns: 'calendar.import' | 'contacts.import';
  accept: string;
  /** Raisons de refus traduites ; les autres sont « refusé par le serveur ». */
  reasons: readonly string[];
  /** Destinations possibles (agendas, carnets) ; choix proposé s'il y en a plusieurs. */
  targets: readonly { id: string; name: string; isDefault: boolean }[];
  run: (file: File, targetId: string | undefined) => Promise<ImportResult>;
  onImported: () => Promise<void>;
  onClose: () => void;
}

export function ImportDialog({
  ns,
  accept,
  reasons,
  targets,
  run,
  onImported,
  onClose,
}: ImportDialogProps) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [targetId, setTargetId] = useState(
    () => (targets.find((c) => c.isDefault) ?? targets[0])?.id ?? '',
  );
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [missingFile, setMissingFile] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const fileId = useId();
  const helpId = useId();
  const selectId = useId();

  const submit = async () => {
    setResult(null);
    if (file === null) {
      setError(t(`${ns}.noFile`));
      setMissingFile(true);
      fileInput.current?.focus();
      return;
    }
    if (isZip(file)) {
      setError(t(`${ns}.zip`));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      setResult(await run(file, targetId === '' ? undefined : targetId));
      await onImported();
    } catch (caught) {
      setError(problemMessage(t, caught));
    } finally {
      setBusy(false);
    }
  };

  const input = 'rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <Dialog open title={t(`${ns}.title`)} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={fileId} className="font-medium">
            {t(`${ns}.file`)}
          </label>
          <input
            ref={fileInput}
            id={fileId}
            type="file"
            accept={accept}
            aria-invalid={missingFile ? true : undefined}
            aria-describedby={helpId}
            className="max-w-full text-sm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setMissingFile(false);
              setResult(null);
              setError(null);
            }}
          />
          <p id={helpId} className="text-sm text-muted">
            {t(`${ns}.help`)}
          </p>
        </div>
        {targets.length > 1 && (
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="font-medium">
              {t(`${ns}.target`)}
            </label>
            <select
              id={selectId}
              value={targetId}
              className={input}
              onChange={(e) => {
                setTargetId(e.target.value);
              }}
            >
              {targets.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {error !== null && <Alert tone="error">{error}</Alert>}
        {result !== null && (
          <Alert tone="info">
            <ul className="flex flex-col gap-1">
              <li>{t(`${ns}.created`, { count: result.created })}</li>
              <li>{t(`${ns}.skipped`, { count: result.skipped })}</li>
              <li>{t(`${ns}.failed`, { count: result.failed.length })}</li>
            </ul>
            {result.failed.length > 0 && (
              <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto text-sm">
                {result.failed.map((failure, index) => (
                  <li key={`${failure.uid ?? ''}-${String(index)}`} className="break-words">
                    {t(`${ns}.failure`, {
                      reason: reasons.includes(failure.reason)
                        ? t(`${ns}.reasons.${failure.reason}`)
                        : t(`${ns}.reasons.other`),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t(`${ns}.close`)}
          </Button>
          <Button type="submit" disabled={busy}>
            {t(`${ns}.submit`)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
