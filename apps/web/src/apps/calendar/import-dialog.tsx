import { Alert, Button, Dialog } from '@newgate/ui';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarInfo, ImportResult } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useRefreshCalendar } from './queries.ts';

const isZip = (file: File) => /\.zip$/i.test(file.name) || /zip/i.test(file.type);

/** Import d'un fichier .ics : bilan importés, déjà présents, refusés (avec la raison). */
export function ImportDialog({
  calendars,
  onClose,
}: {
  calendars: readonly CalendarInfo[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const [file, setFile] = useState<File | null>(null);
  const [calendarId, setCalendarId] = useState(
    () => (calendars.find((c) => c.isDefault) ?? calendars[0])?.id ?? '',
  );
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<{ message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileId = useId();
  const helpId = useId();
  const selectId = useId();

  const submit = async () => {
    setResult(null);
    if (file === null) {
      setError({ message: t('calendar.import.noFile') });
      return;
    }
    if (isZip(file)) {
      setError({ message: t('calendar.import.zip') });
      return;
    }
    setError(null);
    setBusy(true);
    try {
      setResult(await api.importCalendar(file, calendarId === '' ? undefined : calendarId));
      await refresh();
    } catch (caught) {
      setError({ message: problemMessage(t, caught) });
    } finally {
      setBusy(false);
    }
  };

  const input = 'rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <Dialog open title={t('calendar.import.title')} onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={fileId} className="font-medium">
            {t('calendar.import.file')}
          </label>
          <input
            id={fileId}
            type="file"
            accept=".ics,text/calendar"
            aria-describedby={helpId}
            className="max-w-full text-sm"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setResult(null);
              setError(null);
            }}
          />
          <p id={helpId} className="text-sm text-muted">
            {t('calendar.import.help')}
          </p>
        </div>
        {calendars.length > 1 && (
          <div className="flex flex-col gap-1">
            <label htmlFor={selectId} className="font-medium">
              {t('calendar.import.calendar')}
            </label>
            <select
              id={selectId}
              value={calendarId}
              className={input}
              onChange={(e) => {
                setCalendarId(e.target.value);
              }}
            >
              {calendars.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {error !== null && <Alert tone="error">{error.message}</Alert>}
        {result !== null && (
          <Alert tone="info">
            <ul className="flex flex-col gap-1">
              <li>{t('calendar.import.created', { count: result.created })}</li>
              <li>{t('calendar.import.skipped', { count: result.skipped })}</li>
              <li>{t('calendar.import.failed', { count: result.failed.length })}</li>
            </ul>
            {result.failed.length > 0 && (
              <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto text-sm">
                {result.failed.map((failure, index) => (
                  <li key={`${failure.uid ?? ''}-${String(index)}`} className="break-words">
                    {t('calendar.import.failure', {
                      reason:
                        failure.reason === 'maxAttendees'
                          ? t('calendar.import.reasons.maxAttendees')
                          : t('calendar.import.reasons.other'),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </Alert>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('calendar.import.close')}
          </Button>
          <Button type="submit" disabled={busy}>
            {t('calendar.import.submit')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
