import { Alert, Button, cx, Dialog, VisuallyHidden } from '@newgate/ui';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CalendarInfo } from '../../lib/api.ts';
import { downloadText } from '../../lib/download.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useRefreshCalendar } from './queries.ts';

const NAME_MAX = 80;
const COLORS = {
  blue: '#1f5fbf',
  teal: '#00757a',
  green: '#2e7d32',
  ochre: '#9c5700',
  red: '#b3261e',
  pink: '#b0307a',
  violet: '#7b3fb5',
  grey: '#5f6673',
} as const;
const NAMES = Object.keys(COLORS) as (keyof typeof COLORS)[];

/** Nom et couleur d'un agenda, nouveau ou non. */
export function CalendarDialog({
  calendar,
  onClose,
  onSaved,
  onExported,
}: {
  /** Nul : nouvel agenda. */
  calendar: CalendarInfo | null;
  onClose: () => void;
  onSaved: () => void;
  onExported: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const [name, setName] = useState(calendar?.name ?? '');
  const [color, setColor] = useState(calendar === null ? COLORS.blue : calendar.color);
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const known = NAMES.some((n) => COLORS[n] === color?.toLowerCase());

  const save = async () => {
    const next = name.trim();
    if (next === '') {
      setMissing(true);
      field.current?.focus();
      return;
    }
    setMissing(false);
    setBusy(true);
    try {
      if (calendar === null) await api.createCalendar({ name: next, color });
      else {
        // Seulement ce qui change : la couleur posée par un autre logiciel peut avoir une autre forme.
        const changes = {
          ...(next === calendar.name ? {} : { name: next }),
          ...(color === calendar.color ? {} : { color }),
        };
        if (Object.keys(changes).length > 0) await api.updateCalendar(calendar.id, changes);
      }
      await refresh();
      onSaved();
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const exportAll = async (saved: CalendarInfo) => {
    setError(null);
    setBusy(true);
    try {
      const ics = await api.exportCalendar(saved.id);
      downloadText(`${saved.name}.ics`, ics, 'text/calendar;charset=utf-8');
      onExported();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title={t(calendar === null ? 'calendar.calendars.create' : 'calendar.calendars.editTitle')}
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-4 max-sm:gap-5"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void save();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-name`} className="font-medium">
            {t('calendar.calendars.name')}
          </label>
          <input
            ref={field}
            id={`${id}-name`}
            data-autofocus=""
            required
            maxLength={NAME_MAX}
            value={name}
            aria-invalid={missing ? true : undefined}
            aria-describedby={missing ? `${id}-error` : undefined}
            className="rounded-md border border-border bg-bg px-3 py-2 text-text"
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          {missing && (
            <div id={`${id}-error`}>
              <Alert tone="error">{t('calendar.calendars.nameMissing')}</Alert>
            </div>
          )}
        </div>
        <fieldset>
          <legend className="font-medium">{t('calendar.calendars.color')}</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {NAMES.map((one) => (
              <label key={one} className="relative grid size-11 cursor-pointer place-items-center">
                <input
                  type="radio"
                  name={`${id}-color`}
                  className="peer absolute inset-0 size-full cursor-pointer opacity-0"
                  checked={COLORS[one] === color?.toLowerCase()}
                  onChange={() => {
                    setColor(COLORS[one]);
                  }}
                />
                <span
                  aria-hidden="true"
                  className={cx(
                    'pointer-events-none size-8 rounded-full outline-offset-2',
                    'peer-checked:outline-3 peer-checked:outline-text peer-focus-visible:outline-3 peer-focus-visible:outline-accent',
                  )}
                  style={{ backgroundColor: COLORS[one] }}
                />
                <VisuallyHidden>{t(`calendar.calendars.colors.${one}`)}</VisuallyHidden>
              </label>
            ))}
          </div>
          {!known && color !== null && (
            <p className="text-sm text-muted">{t('calendar.calendars.otherColor')}</p>
          )}
        </fieldset>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          {calendar !== null && (
            <Button
              variant="secondary"
              className="me-auto"
              disabled={busy}
              onClick={() => void exportAll(calendar)}
            >
              {t('calendar.calendars.export')}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t('calendar.form.cancel')}
          </Button>
          <Button type="submit" disabled={busy}>
            {t('calendar.form.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
