import { Alert, Button, DateTimeField, Dialog } from '@newgate/ui';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiError,
  type CalendarEvent,
  type CalendarInfo,
  type EventChanges,
  type EventTiming,
  type Occurrence,
  WEEKDAYS,
} from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import type { PageActions } from '../../shell/page-actions.tsx';
import { AlertFields, convertAlerts } from './alert-fields.tsx';
import { firstDayOfWeek, inEventZone, timesOf } from './dates.ts';
import { useRefreshCalendar } from './queries.ts';
import { choiceOf, readRepeat, type RepeatChoice, type RepeatProblem } from './repeat.ts';
import { RepeatFields } from './repeat-fields.tsx';
import { type PlainDate, Temporal } from './temporal.ts';

export type EventFormMode =
  | {
      kind: 'create';
      date: PlainDate;
      slot?: { start: number; end: number } | undefined;
      calendarId?: string | undefined;
    }
  /** Un nouvel événement qui reprend celui-ci, à la date ouverte. */
  | { kind: 'copy'; event: CalendarEvent; occurrence: Occurrence }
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
  repeat: RepeatChoice;
  /** Rappels, en minutes avant le début. */
  alerts: readonly number[];
}

const TITLE_MAX = 500;
const DESCRIPTION_MAX = 10_000;

function initialFields(
  mode: EventFormMode,
  calendars: readonly CalendarInfo[],
  timeZone: string,
  locale: string,
): Fields {
  const firstDay = WEEKDAYS[firstDayOfWeek(locale) - 1] ?? 'mo';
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
      repeat: choiceOf(null, date, firstDay),
      alerts: [],
    };
  }
  const event =
    mode.kind === 'edit'
      ? mode.event
      : {
          ...mode.event,
          // Une copie est un événement de plus, pas une seconde série.
          recurrence: null,
          ...inEventZone(mode.occurrence, mode.occurrence, timeZone),
        };
  const common = {
    title: event.title,
    allDay: event.allDay,
    location: event.location ?? '',
    description: event.description ?? '',
    calendarId: event.calendarId,
    repeat: choiceOf(event.recurrence, event.start.slice(0, 10), firstDay),
    alerts: event.alerts,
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

const isChangedDates = (error: unknown) =>
  error instanceof ApiError && error.type === '/problems/changed-dates';

/** Création et modification d'un événement, d'une série entière ou d'une seule de ses dates (D-134). */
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
  const { t, i18n } = useTranslation();
  const { api } = useServices();
  const refresh = useRefreshCalendar();
  const [initial] = useState(() => initialFields(mode, calendars, timeZone, i18n.language));
  const [fields, setFields] = useState(initial);
  const [uid] = useState(() => crypto.randomUUID());
  const [wrongRepeat, setWrongRepeat] = useState<{ problem: RepeatProblem } | null>(null);
  const repeatFields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (wrongRepeat === null) return;
    repeatFields.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus();
  }, [wrongRepeat]);
  const [invalidEnd, setInvalidEnd] = useState(false);
  const [missingTitle, setMissingTitle] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const titleHelpId = useId();
  const titleErrorId = useId();
  const [error, setError] = useState<unknown>(null);
  /** Rappels avant et après la dernière bascule de « Journée entière ». */
  const [toggled, setToggled] = useState<{
    from: readonly number[];
    to: readonly number[];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { title: useId(), allDay: useId(), location: useId(), description: useId() };
  const calendarId = useId();
  /** Série dont les dates viennent d'un autre logiciel : seuls ses textes changent ici. */
  const fixedDates = mode.kind === 'edit' && mode.event.fixedDates;
  const series = mode.kind === 'edit' && mode.event.recurring;
  /** Une seule date : sa répétition, ses rappels et sa forme restent ceux de la série. */
  const single = mode.kind === 'edit' && mode.event.single;
  /** Le serveur demande avant d'effacer les dates changées une à une. */
  const resetting = isChangedDates(error);
  const endErrorId = useId();
  const eventZone = mode.kind === 'create' ? timeZone : (mode.event.timeZone ?? timeZone);
  const set = (patch: Partial<Fields>) => {
    // Un autre changement ne les efface peut-être plus.
    setError((now: unknown) => (isChangedDates(now) ? null : now));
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
    const repeat = readRepeat(fields.repeat, fields.startDate);
    if ('problem' in repeat) {
      setWrongRepeat(repeat);
      return;
    }
    const { recurrence } = repeat;
    setWrongRepeat(null);
    setBusy(true);
    try {
      if (mode.kind !== 'edit') {
        const input = {
          calendarId: fields.calendarId,
          title: fields.title,
          ...timing,
          ...(fields.location.trim() === '' ? {} : { location: fields.location }),
          ...(fields.description.trim() === '' ? {} : { description: fields.description }),
          ...(recurrence === null ? {} : { recurrence }),
          ...(fields.alerts.length === 0 ? {} : { alerts: [...fields.alerts] }),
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
        const before = readRepeat(initial.repeat, initial.startDate);
        if (JSON.stringify(repeat) !== JSON.stringify(before)) changes.recurrence = recurrence;
        if (fields.alerts.join() !== initial.alerts.join()) changes.alerts = [...fields.alerts];
        if (resetting) changes.resetDates = true;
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
      title={t(
        single
          ? 'calendar.form.editDateTitle'
          : mode.kind === 'edit'
            ? 'calendar.form.editTitle'
            : 'calendar.form.createTitle',
      )}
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
            {t(
              single
                ? 'calendar.form.oneDate'
                : fixedDates
                  ? 'calendar.form.fixedDates'
                  : 'calendar.form.wholeSeries',
            )}
          </Alert>
        )}
        {!fixedDates && (
          <>
            {!single && (
              <div className="flex items-center gap-2">
                <input
                  id={ids.allDay}
                  type="checkbox"
                  className="size-5"
                  checked={fields.allDay}
                  onChange={(e) => {
                    const allDay = e.target.checked;
                    // Un clic par erreur, repris aussitôt, rend les rappels d'avant.
                    const back = toggled?.to === fields.alerts ? toggled.from : null;
                    const alerts = back ?? convertAlerts(fields.alerts, allDay);
                    setToggled({ from: fields.alerts, to: alerts });
                    set({ allDay, alerts });
                  }}
                />
                <label htmlFor={ids.allDay}>{t('calendar.form.allDay')}</label>
              </div>
            )}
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
            {!single && (
              <RepeatFields
                value={fields.repeat}
                start={fields.startDate}
                problem={wrongRepeat?.problem ?? null}
                problemField={repeatFields}
                className={input}
                onChange={(patch) => {
                  setWrongRepeat(null);
                  set({ repeat: { ...fields.repeat, ...patch } });
                }}
              />
            )}
            {!fields.allDay && eventZone !== timeZone && (
              <p className="text-sm text-muted">
                {t('calendar.form.timeZone', { timeZone: eventZone })}
              </p>
            )}
          </>
        )}
        {!single && (
          <AlertFields
            alerts={fields.alerts}
            allDay={fields.allDay}
            others={mode.kind === 'create' ? 0 : mode.event.otherAlerts}
            copied={mode.kind === 'copy'}
            className={input}
            onChange={(alerts) => {
              set({ alerts });
            }}
          />
        )}
        {mode.kind !== 'edit' && calendars.length > 1 && (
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
            {t(resetting ? 'calendar.form.saveAnyway' : 'calendar.form.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
