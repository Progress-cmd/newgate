import { Alert, Button, DateTimeField, Dialog } from '@newgate/ui';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type CalendarEvent,
  type CalendarInfo,
  type EventChanges,
  type EventTiming,
  FREQUENCIES,
  type Recurrence,
} from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { PageActions } from '../../shell/page-actions.tsx';
import { timesOf } from './dates.ts';
import { useRefreshCalendar } from './queries.ts';
import { type PlainDate, Temporal } from './temporal.ts';

export type EventFormMode =
  | {
      kind: 'create';
      date: PlainDate;
      slot?: { start: number; end: number } | undefined;
      calendarId?: string | undefined;
    }
  | { kind: 'edit'; event: CalendarEvent };

interface Fields {
  title: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  /** Dernier jour inclus pour une journée entière (l'API prend une fin exclue). */
  endDate: string;
  endTime: string;
  location: string;
  description: string;
  calendarId: string;
  frequency: Recurrence['frequency'] | 'never';
  /** Dernier jour d'une série ; vide : sans fin. */
  until: string;
}

const TITLE_MAX = 500;
const DESCRIPTION_MAX = 10_000;

function initialFields(mode: EventFormMode, calendars: readonly CalendarInfo[]): Fields {
  if (mode.kind === 'create') {
    const date = mode.date.toString();
    const calendar =
      calendars.find((c) => c.id === mode.calendarId) ??
      calendars.find((c) => c.isDefault) ??
      calendars[0];
    const slot = timesOf(date, mode.slot?.start ?? 9 * 60, mode.slot?.end ?? 10 * 60);
    return {
      title: '',
      allDay: false,
      startDate: date,
      startTime: slot.start.slice(11, 16),
      endDate: slot.end.slice(0, 10),
      endTime: slot.end.slice(11, 16),
      location: '',
      description: '',
      calendarId: calendar?.id ?? '',
      frequency: 'never',
      until: '',
    };
  }
  const { event } = mode;
  const common = {
    title: event.title,
    allDay: event.allDay,
    location: event.location ?? '',
    description: event.description ?? '',
    calendarId: event.calendarId,
    frequency: event.recurrence?.frequency ?? ('never' as const),
    until: event.recurrence?.until ?? '',
  };
  if (event.allDay) {
    const last = Temporal.PlainDate.from(event.end).subtract({ days: 1 });
    return {
      ...common,
      startDate: event.start,
      startTime: '09:00',
      endDate: (Temporal.PlainDate.compare(last, Temporal.PlainDate.from(event.start)) < 0
        ? Temporal.PlainDate.from(event.start)
        : last
      ).toString(),
      endTime: '10:00',
    };
  }
  return {
    ...common,
    startDate: event.start.slice(0, 10),
    startTime: event.start.slice(11, 16),
    endDate: event.end.slice(0, 10),
    endTime: event.end.slice(11, 16),
  };
}

/** Début et fin pour l'API, ou `null` si la fin ne suit pas le début. */
function timingOf(f: Fields, timeZone: string): EventTiming | null {
  try {
    if (f.allDay) {
      const start = Temporal.PlainDate.from(f.startDate);
      const end = Temporal.PlainDate.from(f.endDate).add({ days: 1 });
      if (Temporal.PlainDate.compare(end, start) <= 0) return null;
      return { start: start.toString(), end: end.toString(), allDay: true, timeZone };
    }
    const start = `${f.startDate}T${f.startTime}`;
    const end = `${f.endDate}T${f.endTime}`;
    const order = Temporal.PlainDateTime.compare(
      Temporal.PlainDateTime.from(end),
      Temporal.PlainDateTime.from(start),
    );
    return order > 0 ? { start, end, allDay: false, timeZone } : null;
  } catch {
    return null;
  }
}

const sameTiming = (a: Fields, b: Fields) =>
  a.allDay === b.allDay &&
  a.startDate === b.startDate &&
  a.endDate === b.endDate &&
  (a.allDay || (a.startTime === b.startTime && a.endTime === b.endTime));

const recurrenceOf = (f: Fields): Recurrence | null =>
  f.frequency === 'never'
    ? null
    : { frequency: f.frequency, until: f.until === '' ? null : f.until };

/** Création et modification d'un événement ; une série change en entier (D-103). */
export function EventForm({
  mode,
  calendars,
  timeZone,
  exclusive,
  returnFocusTo,
  onClose,
  onSaved,
}: {
  mode: EventFormMode;
  calendars: readonly CalendarInfo[];
  /** Fuseau de l'affichage, pris pour un nouvel événement. */
  timeZone: string;
  /** Une écriture retire l'annulation de la précédente, qui écraserait celle-ci. */
  exclusive: PageActions['exclusive'];
  /** Le bouton d'origine (dans le détail) n'existe plus à la fermeture. */
  returnFocusTo: () => HTMLElement | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const [initial] = useState(() => initialFields(mode, calendars));
  const [fields, setFields] = useState(initial);
  const [uid] = useState(() => crypto.randomUUID());
  const [invalidUntil, setInvalidUntil] = useState<'untilInvalid' | 'untilBeforeStart' | null>(
    null,
  );
  const untilInput = useRef<HTMLInputElement>(null);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const [missingTitle, setMissingTitle] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const titleHelpId = useId();
  const titleErrorId = useId();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const ids = { title: useId(), allDay: useId(), location: useId(), description: useId() };
  const calendarId = useId();
  const repeatId = useId();
  /** Série dont les dates viennent d'un autre logiciel : seuls ses textes changent ici. */
  const fixedDates = mode.kind === 'edit' && mode.event.fixedDates;
  const series = mode.kind === 'edit' && mode.event.recurring;
  const endErrorId = useId();
  const eventZone = mode.kind === 'edit' ? (mode.event.timeZone ?? timeZone) : timeZone;
  const set = (patch: Partial<Fields>) => {
    setFields((f) => ({ ...f, ...patch }));
  };

  const save = async () => {
    if (fields.title.trim() === '') {
      setMissingTitle(true);
      titleInput.current?.focus();
      return;
    }
    setMissingTitle(false);
    const timing = timingOf(fields, eventZone);
    if (timing === null) {
      setInvalidEnd(true);
      return;
    }
    setInvalidEnd(false);
    // Une date incomplète ou impossible se lit comme un champ vide, donc « sans fin ».
    if (untilInput.current?.validity.badInput === true) {
      setInvalidUntil('untilInvalid');
      return;
    }
    const recurrence = recurrenceOf(fields);
    // Les dates s'écrivent AAAA-MM-JJ : leur ordre est celui du texte.
    if (recurrence?.until != null && recurrence.until < fields.startDate) {
      setInvalidUntil('untilBeforeStart');
      return;
    }
    setInvalidUntil(null);
    setBusy(true);
    try {
      if (mode.kind === 'create') {
        const input = {
          calendarId: fields.calendarId,
          title: fields.title,
          ...timing,
          ...(fields.location.trim() === '' ? {} : { location: fields.location }),
          ...(fields.description.trim() === '' ? {} : { description: fields.description }),
          ...(recurrence === null ? {} : { recurrence }),
          uid,
        };
        await exclusive(() => api.createEvent(input));
      } else {
        const changes: EventChanges = {};
        if (fields.title !== initial.title) changes.title = fields.title;
        if (fields.location !== initial.location) changes.location = fields.location || null;
        if (fields.description !== initial.description) {
          changes.description = fields.description || null;
        }
        if (!sameTiming(fields, initial)) Object.assign(changes, timing);
        if (fields.frequency !== initial.frequency || fields.until !== initial.until) {
          changes.recurrence = recurrence;
        }
        if (Object.keys(changes).length > 0) {
          await exclusive(() => api.updateEvent(mode.event.id, changes));
        }
      }
      await refresh();
      onSaved();
      onClose();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  };

  const input = 'rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <Dialog
      open
      title={mode.kind === 'create' ? t('calendar.form.createTitle') : t('calendar.form.editTitle')}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
    >
      <form
        className="flex flex-col gap-4 max-sm:gap-5"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void save();
        }}
      >
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.title} className="font-medium">
            {t('calendar.form.title')}
          </label>
          <input
            ref={titleInput}
            id={ids.title}
            data-autofocus=""
            required
            aria-invalid={missingTitle ? true : undefined}
            aria-describedby={missingTitle ? `${titleHelpId} ${titleErrorId}` : titleHelpId}
            maxLength={TITLE_MAX}
            value={fields.title}
            className={input}
            onChange={(e) => {
              set({ title: e.target.value });
            }}
          />
          <p id={titleHelpId} className="text-sm text-muted">
            {t('calendar.form.titleRequired')}
          </p>
          {missingTitle && (
            <div id={titleErrorId}>
              <Alert tone="error">{t('calendar.form.titleMissing')}</Alert>
            </div>
          )}
        </div>
        {series && (
          <Alert tone="info">
            {t(fixedDates ? 'calendar.form.fixedDates' : 'calendar.form.wholeSeries')}
          </Alert>
        )}
        {!fixedDates && (
          <>
            <div className="flex items-center gap-2">
              <input
                id={ids.allDay}
                type="checkbox"
                className="size-5"
                checked={fields.allDay}
                onChange={(e) => {
                  set({ allDay: e.target.checked });
                }}
              />
              <label htmlFor={ids.allDay}>{t('calendar.form.allDay')}</label>
            </div>
            <DateTimeField
              legend={t('calendar.form.start')}
              dateLabel={t('calendar.form.date')}
              timeLabel={t('calendar.form.time')}
              date={fields.startDate}
              time={fields.allDay ? undefined : fields.startTime}
              onDateChange={(startDate) => {
                set({ startDate });
              }}
              onTimeChange={(startTime) => {
                set({ startTime });
              }}
            />
            <DateTimeField
              legend={t('calendar.form.end')}
              dateLabel={t('calendar.form.date')}
              timeLabel={t('calendar.form.time')}
              date={fields.endDate}
              time={fields.allDay ? undefined : fields.endTime}
              invalid={invalidEnd}
              describedBy={invalidEnd ? endErrorId : undefined}
              onDateChange={(endDate) => {
                set({ endDate });
              }}
              onTimeChange={(endTime) => {
                set({ endTime });
              }}
            />
            {invalidEnd && (
              <div id={endErrorId}>
                <Alert tone="error">{t('calendar.form.endBeforeStart')}</Alert>
              </div>
            )}
            <div className="flex flex-wrap gap-4">
              <div className="flex flex-col gap-1">
                <label htmlFor={`${repeatId}-frequency`} className="font-medium">
                  {t('calendar.form.repeat')}
                </label>
                <select
                  id={`${repeatId}-frequency`}
                  value={fields.frequency}
                  className={input}
                  onChange={(e) => {
                    set({ frequency: e.target.value as Fields['frequency'] });
                  }}
                >
                  {(['never', ...FREQUENCIES] as const).map((frequency) => (
                    <option key={frequency} value={frequency}>
                      {t(`calendar.repeat.${frequency}`)}
                    </option>
                  ))}
                </select>
              </div>
              {fields.frequency !== 'never' && (
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${repeatId}-until`} className="font-medium">
                    {t('calendar.form.until')}
                  </label>
                  <input
                    ref={untilInput}
                    id={`${repeatId}-until`}
                    type="date"
                    min={fields.startDate}
                    value={fields.until}
                    aria-invalid={invalidUntil === null ? undefined : true}
                    aria-describedby={`${repeatId}-help${invalidUntil === null ? '' : ` ${repeatId}-error`}`}
                    className={input}
                    onChange={(e) => {
                      set({ until: e.target.value });
                    }}
                  />
                  <p id={`${repeatId}-help`} className="text-sm text-muted">
                    {t('calendar.form.untilHelp')}
                  </p>
                </div>
              )}
            </div>
            {fields.frequency === 'monthly' && Number(fields.startDate.slice(8, 10)) > 28 && (
              <p className="text-sm text-muted">{t('calendar.form.shortMonths')}</p>
            )}
            {invalidUntil !== null && (
              <div id={`${repeatId}-error`}>
                <Alert tone="error">{t(`calendar.form.${invalidUntil}`)}</Alert>
              </div>
            )}
            {!fields.allDay && eventZone !== timeZone && (
              <p className="text-sm text-muted">
                {t('calendar.form.timeZone', { timeZone: eventZone })}
              </p>
            )}
          </>
        )}
        {mode.kind === 'create' && calendars.length > 1 && (
          <div className="flex flex-col gap-1">
            <label htmlFor={calendarId} className="font-medium">
              {t('calendar.form.calendar')}
            </label>
            <select
              id={calendarId}
              value={fields.calendarId}
              className={input}
              onChange={(e) => {
                set({ calendarId: e.target.value });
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
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.location} className="font-medium">
            {t('calendar.form.location')}
          </label>
          <input
            id={ids.location}
            maxLength={TITLE_MAX}
            value={fields.location}
            className={input}
            onChange={(e) => {
              set({ location: e.target.value });
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.description} className="font-medium">
            {t('calendar.form.description')}
          </label>
          <textarea
            id={ids.description}
            rows={4}
            maxLength={DESCRIPTION_MAX}
            value={fields.description}
            className={input}
            onChange={(e) => {
              set({ description: e.target.value });
            }}
          />
        </div>
        {error !== null && <Alert tone="error">{problemMessage(t, error)}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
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
