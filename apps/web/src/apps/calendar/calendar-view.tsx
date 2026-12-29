import { Alert, Button, Icon, Spinner, useAnnounce, VisuallyHidden } from '@newgate/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuthUser } from '../../lib/auth.ts';
import type { CalendarEvent, CalendarInfo, Occurrence } from '../../lib/api.ts';
import { useOnline } from '../../lib/online.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { useSettled } from '../../lib/use-settled.ts';
import { ImportDialog } from '../../shell/import-dialog.tsx';
import { usePageActions } from '../../shell/page-actions.tsx';
import { SearchField } from '../../shell/search-field.tsx';
import { ShellLayout } from '../../shell/shell-layout.tsx';
import { BirthdayDetails } from './birthday-details.tsx';
import { BIRTHDAYS, BIRTHDAYS_COLOR, birthdayOccurrence, birthdaysIn } from './birthdays.ts';
import { CalendarDialog } from './calendar-dialog.tsx';
import { CalendarList } from './calendar-list.tsx';
import {
  firstDayOfWeek,
  idOf,
  inEventZone,
  minuteOfDay,
  parseDate,
  periodLabel,
  rangeOf,
  shift,
  spanOf,
  type Times,
  today as todayIn,
  viewerTimeZone,
  whenLabel,
} from './dates.ts';
import { EventDetails } from './event-details.tsx';
import { EventForm, type EventFormMode } from './event-form.tsx';
import { ListView } from './list-view.tsx';
import { MiniMonth } from './mini-month.tsx';
import { MonthView } from './month-view.tsx';
import {
  useBirthdays,
  useCalendars,
  useOccurrences,
  useRefreshCalendar,
  useRefreshOnVisible,
} from './queries.ts';
import { CALENDAR_VIEWS, type CalendarSearch, type CalendarViewName } from './search.ts';
import type { PlainDate } from './temporal.ts';
import { SearchResults } from './search-results.tsx';
import { TimeView } from './time-view.tsx';

/** Sous 640 px de large, la vue jour par défaut (une seule colonne lisible). */
const SMALL_SCREEN = '(max-width: 639px)';

function defaultView(): CalendarViewName {
  const small = typeof window.matchMedia === 'function' && window.matchMedia(SMALL_SCREEN).matches;
  return small ? 'day' : 'month';
}

/** Heure qui avance avec la montre, pour le trait des vues semaine et jour. */
function useNow(timeZone: string): number {
  const [now, setNow] = useState(() => minuteOfDay(timeZone));
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(minuteOfDay(timeZone));
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, [timeZone]);
  return now;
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
  const { api, preferences } = useServices();
  const online = useOnline();
  const announce = useAnnounce();
  const heading = useRef<HTMLHeadingElement>(null);
  /** Pendant une recherche, la période n'est pas à l'écran. */
  const focusPeriod = () => heading.current ?? document.querySelector<HTMLElement>('h1');

  const [opened, setOpened] = useState<Occurrence | null>(null);
  const [form, setForm] = useState<EventFormMode | null>(null);
  const [typed, setTyped] = useState('');
  const query = useSettled(typed.trim());
  /** Dès la première lettre ; le champ vidé rend aussitôt l'agenda. */
  const searching = typed.trim() !== '';
  const [importing, setImporting] = useState(false);
  /** Agenda à nommer ; nul : un nouveau. */
  const [naming, setNaming] = useState<CalendarInfo | null | undefined>(undefined);
  const nowMinute = useNow(timeZone);
  const page = usePageActions('calendar');
  const { sub } = user.profile;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(
    () => new Set(preferences.hiddenCalendars(sub)),
  );
  /** Heures posées à l'écran en attendant le serveur, par occurrence. */
  const [moved, setMoved] = useState<ReadonlyMap<string, Times>>(new Map());
  const shown = useMemo(
    () =>
      (occurrences.data?.items ?? [])
        .filter((o) => !hidden.has(o.calendarId))
        .map((o) => ({ ...o, ...moved.get(o.occurrenceId) })),
    [occurrences.data, hidden, moved],
  );
  const birthdays = useBirthdays(!hidden.has(BIRTHDAYS));
  const all = [
    ...(hidden.has(BIRTHDAYS) ? [] : birthdaysIn(birthdays.data ?? [], range)).map((one) => {
      const { name } = one.contact;
      return birthdayOccurrence(
        one,
        one.age === null
          ? t('calendar.birthdays.event', { name })
          : t('calendar.birthdays.eventAge', { name, count: one.age }),
      );
    }),
    ...shown,
  ];
  /** Heures connues du serveur des événements en cours de déplacement : celles où ramène l'annulation. */
  const saved = useRef(new Map<string, { times: Times; pending: number }>());
  const move = async (occurrence: Occurrence, times: Times) => {
    const key = occurrence.occurrenceId;
    const known = saved.current.get(key) ?? {
      times: occurrences.data?.items.find((o) => o.occurrenceId === key) ?? occurrence,
      pending: 0,
    };
    known.pending += 1;
    saved.current.set(key, known);
    const write = async (to: Times) => {
      await api.updateEvent(idOf(occurrence), inEventZone(occurrence, to, timeZone));
      await refresh();
    };
    page.report(null);
    setMoved((now) => new Map(now).set(key, times));
    try {
      const before = await page.exclusive(async () => {
        const { start, end } = known.times;
        await write(times);
        known.times = times;
        return { start, end };
      });
      page.notify(
        t(occurrence.recurring ? 'calendar.movedDate' : 'calendar.moved', {
          title: occurrence.title,
          when: whenLabel({ ...occurrence, ...times }, locale),
        }),
        () => write(before),
      );
    } catch (error) {
      page.report(error);
    } finally {
      known.pending -= 1;
      if (known.pending === 0) saved.current.delete(key);
      setMoved((now) => {
        // Déplacé de nouveau entre-temps : ces heures-là attendent encore.
        if (now.get(key) !== times) return now;
        const next = new Map(now);
        next.delete(key);
        return next;
      });
    }
  };
  /** Un nouvel événement va dans un agenda affiché : il disparaîtrait sinon à l'enregistrement. */
  const visible = calendars.data?.filter((c) => !hidden.has(c.id));
  const create = (day: PlainDate, slot?: { start: number; end: number }) => {
    if (calendars.data === undefined) return;
    setForm({
      kind: 'create',
      date: day,
      slot,
      calendarId: (visible?.find((c) => c.isDefault) ?? visible?.[0])?.id,
    });
  };

  const go = (next: { view?: CalendarViewName; date?: PlainDate }) => {
    setTyped('');
    void navigate({
      to: '/calendar',
      search: { view: next.view ?? view, date: (next.date ?? date).toString() },
    });
  };
  const toggle = (id: string) => {
    const next = new Set(hidden);
    if (!next.delete(id)) next.add(id);
    setHidden(next);
    // Sans ceux qui n'existent plus.
    preferences.hideCalendars(
      sub,
      [...next].filter((one) => one === BIRTHDAYS || calendars.data?.some((c) => c.id === one)),
    );
  };
  const calendarOf = (calendarId: string) => {
    if (calendarId === BIRTHDAYS) {
      return { color: BIRTHDAYS_COLOR, name: t('calendar.birthdays.title') };
    }
    const calendar = calendars.data?.find((c) => c.id === calendarId);
    return { color: calendar?.color ?? null, name: calendar?.name };
  };
  const viewProps = {
    range,
    label,
    today,
    occurrences: all,
    onCreate: create,
    onMove: (occurrence: Occurrence, times: Times) => void move(occurrence, times),
    calendarOf,
    onOpen: setOpened,
    onDay: (day: PlainDate) => {
      go({ view: 'day', date: day });
    },
  };

  return (
    <ShellLayout
      user={user}
      title={t('calendar.title')}
      search={
        <SearchField
          label={t('calendar.search.label')}
          value={typed}
          maxLength={200}
          onChange={setTyped}
        />
      }
      sidebar={{
        label: t('calendar.sidebar'),
        action: (
          <Button
            disabled={calendars.data === undefined}
            onClick={() => {
              create(date);
            }}
          >
            <Icon name="plus" />
            {t('calendar.newEvent')}
          </Button>
        ),
        content: (
          <div className="flex flex-col gap-4">
            <MiniMonth
              date={date}
              today={today}
              onPick={(day) => {
                go({ date: day });
              }}
            />
            {calendars.data !== undefined && (
              <CalendarList
                calendars={calendars.data}
                hidden={hidden}
                onToggle={toggle}
                onEdit={setNaming}
                onCreate={() => {
                  setNaming(null);
                }}
              />
            )}
          </div>
        ),
      }}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 tabIndex={-1} className="text-xl font-semibold outline-none">
            {t('calendar.title')}
          </h1>
          <Button
            variant="secondary"
            aria-label={t('calendar.import.title')}
            onClick={() => {
              setImporting(true);
            }}
          >
            {t('calendar.import.open')}
          </Button>
        </div>
        {page.alerts}
        {!online && <Alert tone="info">{t('calendar.offline')}</Alert>}
        {searching ? (
          <SearchResults
            query={query}
            timeZone={timeZone}
            calendarOf={calendarOf}
            onOpen={setOpened}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 max-sm:gap-3">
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
              <div
                role="group"
                aria-label={t('calendar.views.label')}
                className="flex flex-wrap gap-1 max-sm:w-full"
              >
                {CALENDAR_VIEWS.map((name) => (
                  <Button
                    key={name}
                    variant={name === view ? 'primary' : 'ghost'}
                    aria-pressed={name === view}
                    className="px-3 max-sm:flex-1"
                    onClick={() => {
                      go({ view: name });
                    }}
                  >
                    {t(`calendar.views.${name}`)}
                  </Button>
                ))}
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
            {occurrences.isError && (
              <Alert tone="error">{problemMessage(t, occurrences.error)}</Alert>
            )}
            {calendars.isError && <Alert tone="error">{problemMessage(t, calendars.error)}</Alert>}
            {birthdays.isError && !hidden.has(BIRTHDAYS) && (
              <Alert tone="info">{t('calendar.birthdays.failed')}</Alert>
            )}
            {occurrences.data?.truncated === true && (
              <Alert tone="info">{t('calendar.truncated')}</Alert>
            )}
            {occurrences.isPending && <Spinner label={t('app.loading')} />}
            {occurrences.data !== undefined && all.length === 0 && (
              <p className="text-muted">{t('calendar.empty')}</p>
            )}
            {view === 'month' && <MonthView {...viewProps} />}
            {view === 'list' && <ListView {...viewProps} />}
            {(view === 'week' || view === 'day') && (
              <TimeView {...viewProps} nowMinute={nowMinute} />
            )}
          </>
        )}
      </div>
      {page.toast}
      {naming !== undefined && (
        <CalendarDialog
          calendar={naming}
          onClose={() => {
            setNaming(undefined);
          }}
          onSaved={() => {
            announce(t('calendar.calendars.saved'));
          }}
          onExported={() => {
            announce(t('calendar.calendars.exported'));
          }}
        />
      )}
      {opened?.calendarId === BIRTHDAYS && (
        <BirthdayDetails
          occurrence={opened}
          birthday={birthdays.data?.find((b) => b.contactId === opened.eventId)?.birthday}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
      {opened !== null && opened.calendarId !== BIRTHDAYS && (
        <EventDetails
          occurrence={opened}
          exclusive={page.exclusive}
          calendarName={calendarOf(opened.calendarId).name}
          returnFocusTo={focusPeriod}
          onClose={() => {
            setOpened(null);
          }}
          onDeleted={(single) => {
            announce(t(single ? 'calendar.announce.dateDeleted' : 'calendar.announce.deleted'));
          }}
          onShow={
            searching
              ? () => {
                  setOpened(null);
                  // Masqué, son agenda ne montrerait pas l'événement.
                  if (hidden.has(opened.calendarId)) toggle(opened.calendarId);
                  go({ date: spanOf(opened).start.toPlainDate() });
                }
              : undefined
          }
          onCopy={(event: CalendarEvent) => {
            setOpened(null);
            setForm({ kind: 'copy', event, occurrence: opened });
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
          exclusive={page.exclusive}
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
          reasons={['maxAttendees', 'overQuota']}
          targets={calendars.data}
          run={(file, calendarId) => page.exclusive(() => api.importCalendar(file, calendarId))}
          onImported={refresh}
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
    </ShellLayout>
  );
}
