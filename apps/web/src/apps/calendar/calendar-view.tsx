import { Alert, Button, Spinner, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import type { CalendarEvent, Occurrence } from '../../lib/api.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { ImportDialog } from '../../shell/import-dialog.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import {
  firstDayOfWeek,
  parseDate,
  periodLabel,
  rangeOf,
  shift,
  today as todayIn,
  viewerTimeZone,
} from './dates.ts';
import { EventDetails } from './event-details.tsx';
import { EventForm, type EventFormMode } from './event-form.tsx';
import { MonthView } from './month-view.tsx';
import {
  useCalendars,
  useOccurrences,
  useRefreshCalendar,
  useRefreshOnVisible,
} from './queries.ts';
import { CALENDAR_VIEWS, type CalendarSearch, type CalendarViewName } from './search.ts';
import type { PlainDate } from './temporal.ts';
import { TimeView } from './time-view.tsx';

/** Sous 640 px de large, la vue jour par défaut (une seule colonne lisible). */
const SMALL_SCREEN = '(max-width: 639px)';

function defaultView(): CalendarViewName {
  const small = typeof window.matchMedia === 'function' && window.matchMedia(SMALL_SCREEN).matches;
  return small ? 'day' : 'month';
}

export function CalendarView({ user }: { user: AuthUser }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // Le routeur importe ce fichier : son type y est circulaire (any), d'où la lecture par unknown.
  const search = useSearch({ strict: false }) as unknown as CalendarSearch;
  const navigate = useNavigate();
  const [timeZone] = useState(viewerTimeZone);
  const [fallbackView] = useState(defaultView);
  const view = search.view ?? fallbackView;
  const today = todayIn(timeZone);
  const date = parseDate(search.date) ?? today;
  const range = rangeOf(view, date, firstDayOfWeek(locale));
  const label = periodLabel(view, date, range, locale);

  const calendars = useCalendars();
  const occurrences = useOccurrences({
    from: range.from.toString(),
    to: range.to.toString(),
    timeZone,
  });
  useRefreshOnVisible();
  const refresh = useRefreshCalendar();
  const { api } = useServices();
  const online = useOnline();
  const announce = useAnnounce();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusPeriod = () => heading.current;

  const [opened, setOpened] = useState<Occurrence | null>(null);
  const [form, setForm] = useState<EventFormMode | null>(null);
  const [importing, setImporting] = useState(false);

  const go = (next: { view?: CalendarViewName; date?: PlainDate }) => {
    void navigate({
      to: '/calendar',
      search: { view: next.view ?? view, date: (next.date ?? date).toString() },
    });
  };
  const calendarOf = (calendarId: string) => {
    const calendar = calendars.data?.find((c) => c.id === calendarId);
    return { color: calendar?.color ?? null, name: calendar?.name };
  };
  const viewProps = {
    range,
    label,
    today,
    occurrences: occurrences.data?.items ?? [],
    calendarOf,
    onOpen: setOpened,
    onDay: (day: PlainDate) => {
      go({ view: 'day', date: day });
    },
  };

  return (
    <ShellLayout user={user} title={t('calendar.title')}>
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t('calendar.title')}</h1>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              className="px-3"
              onClick={() => {
                go({ date: shift(view, date, -1) });
              }}
            >
              <span aria-hidden="true" className="rtl:-scale-x-100">
                ‹
              </span>
              <VisuallyHidden>{t('calendar.previous')}</VisuallyHidden>
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                go({ date: todayIn(timeZone) });
              }}
            >
              {t('calendar.today')}
            </Button>
            <Button
              variant="secondary"
              className="px-3"
              onClick={() => {
                go({ date: shift(view, date, 1) });
              }}
            >
              <span aria-hidden="true" className="rtl:-scale-x-100">
                ›
              </span>
              <VisuallyHidden>{t('calendar.next')}</VisuallyHidden>
            </Button>
          </div>
          <div role="group" aria-label={t('calendar.views.label')} className="flex gap-1">
            {CALENDAR_VIEWS.map((name) => (
              <Button
                key={name}
                variant={name === view ? 'primary' : 'ghost'}
                aria-pressed={name === view}
                className="px-3"
                onClick={() => {
                  go({ view: name });
                }}
              >
                {t(`calendar.views.${name}`)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              aria-label={t('calendar.import.title')}
              onClick={() => {
                setImporting(true);
              }}
            >
              {t('calendar.import.open')}
            </Button>
            <Button
              disabled={calendars.data === undefined}
              onClick={() => {
                setForm({ kind: 'create', date });
              }}
            >
              {t('calendar.newEvent')}
            </Button>
          </div>
        </div>
        <h2
          ref={heading}
          tabIndex={-1}
          aria-live="polite"
          className="text-lg font-medium outline-none first-letter:uppercase"
        >
          {label}
        </h2>
        {!online && <Alert tone="info">{t('calendar.offline')}</Alert>}
        {occurrences.isError && <Alert tone="error">{problemMessage(t, occurrences.error)}</Alert>}
        {calendars.isError && <Alert tone="error">{problemMessage(t, calendars.error)}</Alert>}
        {occurrences.data?.truncated === true && (
          <Alert tone="info">{t('calendar.truncated')}</Alert>
        )}
        {occurrences.isPending && <Spinner label={t('app.loading')} />}
        {occurrences.data?.items.length === 0 && (
          <p className="text-muted">{t('calendar.empty')}</p>
        )}
        {view === 'month' ? <MonthView {...viewProps} /> : <TimeView {...viewProps} />}
      </div>
      {opened !== null && (
        <EventDetails
          occurrence={opened}
          calendarName={calendarOf(opened.calendarId).name}
          returnFocusTo={focusPeriod}
          onClose={() => {
            setOpened(null);
          }}
          onDeleted={() => {
            announce(t('calendar.announce.deleted'));
          }}
          onEdit={(event: CalendarEvent) => {
            setOpened(null);
            setForm({ kind: 'edit', event });
          }}
        />
      )}
      {form !== null && calendars.data !== undefined && (
        <EventForm
          mode={form}
          calendars={calendars.data}
          timeZone={timeZone}
          returnFocusTo={focusPeriod}
          onClose={() => {
            setForm(null);
          }}
          onSaved={() => {
            announce(t('calendar.announce.saved'));
          }}
        />
      )}
      {importing && calendars.data !== undefined && (
        <ImportDialog
          ns="calendar.import"
          accept=".ics,text/calendar"
          reasons={['maxAttendees']}
          targets={calendars.data}
          run={(file, calendarId) => api.importCalendar(file, calendarId)}
          onImported={refresh}
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
    </ShellLayout>
  );
}
