import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type ApiClient,
  ApiError,
  type CalendarEvent,
  type CalendarInfo,
  type FoundEvent,
  type ImportResult,
  type Occurrence,
} from '../../lib/api.ts';
import fr from '../../locales/fr.json';
import { createPreferences } from '../../lib/preferences.ts';
import { axeViolations, memoryStorage, renderApp } from '../../test-support.tsx';
import { Temporal } from './temporal.ts';

const VIEWER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const CALENDARS: CalendarInfo[] = [
  { id: 'cal-a', name: 'Personnel', color: '#3366ff', isDefault: true },
  { id: 'cal-b', name: 'Travail', color: null, isDefault: false },
];

const occurrence = (o: Partial<Occurrence> & Pick<Occurrence, 'title' | 'start' | 'end'>) => ({
  eventId: `ev-${o.title}`,
  occurrenceId: `oc-${o.title}-${o.start}`,
  calendarId: 'cal-a',
  allDay: false,
  timeZone: 'Europe/Paris',
  recurring: false,
  ...o,
});

const DENTIST = occurrence({
  eventId: 'ev1',
  title: 'Dentiste',
  start: '2026-12-08T10:00:00',
  end: '2026-12-08T11:00:00',
});
const DENTIST_EVENT: CalendarEvent = {
  id: 'ev1',
  calendarId: 'cal-a',
  uid: 'uid-1',
  title: 'Dentiste',
  start: '2026-12-08T10:00:00',
  end: '2026-12-08T11:00:00',
  allDay: false,
  timeZone: 'Europe/Paris',
  location: 'Cabinet du Dr Martin',
  description: '<script>alert("x")</script><img src=x onerror=alert(1)>',
  recurring: false,
  single: false,
  recurrence: null,
  fixedDates: false,
  alerts: [],
  otherAlerts: 0,
};

function fakeCalendar(occurrences: Occurrence[] = [DENTIST], truncated = false) {
  let refusal: Error | null = null;
  let held: Promise<CalendarEvent> | null = null;
  let found: FoundEvent[] = [];
  const events = new Map<string, CalendarEvent>([['ev1', DENTIST_EVENT]]);
  const api: Partial<ApiClient> = {
    listCalendars: vi.fn(() => Promise.resolve(CALENDARS)),
    listContactBirthdays: vi.fn<ApiClient['listContactBirthdays']>(() => Promise.resolve([])),
    listOccurrences: vi.fn(() => Promise.resolve({ items: occurrences, truncated })),
    searchEvents: vi.fn(() => Promise.resolve({ items: found, truncated: false })),
    getEvent: vi.fn((id: string) =>
      Promise.resolve(
        events.get(id) ?? {
          ...DENTIST_EVENT,
          id,
          title: 'Réunion hebdo',
          description: null,
          location: null,
          recurring: true,
          fixedDates: true,
        },
      ),
    ),
    createCalendar: vi.fn(() => Promise.resolve(CALENDARS[0] as CalendarInfo)),
    updateCalendar: vi.fn(() => Promise.resolve(CALENDARS[0] as CalendarInfo)),
    createEvent: vi.fn(() => Promise.resolve(DENTIST_EVENT)),
    updateEvent: vi.fn(() => {
      const first = held;
      held = null;
      if (first !== null) return first;
      return refusal === null ? Promise.resolve(DENTIST_EVENT) : Promise.reject(refusal);
    }),
    deleteEvent: vi.fn(() => Promise.resolve()),
    exportCalendar: vi.fn(() => Promise.resolve('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')),
    importCalendar: vi.fn(() =>
      Promise.resolve<ImportResult>({
        created: 2,
        skipped: 1,
        failed: [{ uid: 'big@x', reason: 'maxAttendees' }],
      }),
    ),
  };
  const refuse = (error: Error) => {
    refusal = error;
  };
  /** Retient la prochaine écriture ; la fonction rendue la fait échouer. */
  const hold = () => {
    let fail: (error: Error) => void = () => undefined;
    held = new Promise((_, reject) => {
      fail = reject;
    });
    return (error: Error) => {
      fail(error);
    };
  };
  const find = (items: FoundEvent[]) => {
    found = items;
  };
  return { api, refuse, hold, find, events };
}

function openCalendar(path: string, occurrences?: Occurrence[], truncated?: boolean) {
  const { api, ...rest } = fakeCalendar(occurrences, truncated);
  const view = renderApp({ path, api });
  return { api, view, ...rest };
}

const period = () => screen.findByRole('heading', { level: 2 });

async function tabTo(user: UserEvent, name: string): Promise<void> {
  const target = await screen.findByRole('button', { name });
  for (let i = 0; i < 40 && document.activeElement !== target; i += 1) await user.tab();
  expect(document.activeElement).toBe(target);
}

const column = (day: string) => document.querySelector(`[data-column="${day}"]`) as Element;

/** Case du jour en vue mois, trouvée par le nom complet de son bouton. */
const dayButton = (name: string) => within(screen.getByRole('main')).getByRole('button', { name });
const dayCell = (name: string) => dayButton(name).closest('td') as HTMLElement;

// Pages chargées à la demande, polyfill Temporal compris : à précharger hors de la fenêtre de findBy.
beforeAll(async () => {
  await import('./pages.tsx');
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, 'matchMedia');
});

describe('calendar: views', () => {
  it('starts the week on Monday with 24-hour times in French, Intl formats in English', async () => {
    const { api, view } = openCalendar('/calendar?view=week&date=2026-12-08');
    expect(await screen.findByRole('heading', { level: 1, name: 'Agenda' })).toBeTruthy();
    expect((await period()).textContent).toMatch(/^7\s?–\s?13 déc\. 2026$/);
    const region = await screen.findByRole('region', { name: /déc\. 2026/ });
    const days = within(region).getAllByRole('button', { name: /2026$/ });
    expect(days.map((d) => d.getAttribute('aria-label'))).toEqual([
      'lundi 7 décembre 2026',
      'mardi 8 décembre 2026',
      'mercredi 9 décembre 2026',
      'jeudi 10 décembre 2026',
      'vendredi 11 décembre 2026',
      'samedi 12 décembre 2026',
      'dimanche 13 décembre 2026',
    ]);
    expect(within(region).getByText('13:00')).toBeTruthy();
    expect(await within(region).findByRole('button', { name: /Dentiste/ })).toBeTruthy();
    expect(api.listOccurrences).toHaveBeenCalledWith({
      from: '2026-12-07',
      to: '2026-12-14',
      timeZone: VIEWER_TZ,
    });

    await act(() => view.i18n.changeLanguage('en'));
    const english = await screen.findByRole('region', { name: /2026/ });
    await waitFor(() => {
      expect(
        within(english).getAllByRole('button', { name: /2026$/ })[0]?.getAttribute('aria-label'),
      ).toBe('Sunday, December 6, 2026');
    });
    expect(within(english).getByText(/^1:00\sPM$/)).toBeTruthy();
  });

  it('shows an event over several days on each of its days in the month view', async () => {
    openCalendar('/calendar?view=month&date=2026-12-08', [
      occurrence({
        title: 'Séminaire',
        start: '2026-12-08',
        end: '2026-12-11',
        allDay: true,
        timeZone: null,
      }),
      occurrence({
        title: 'Garde de nuit',
        start: '2026-12-14T22:00:00',
        end: '2026-12-15T02:00:00',
      }),
      occurrence({
        title: 'Fin à minuit',
        start: '2026-12-20T23:00:00',
        end: '2026-12-21T00:00:00',
      }),
    ]);
    expect((await period()).textContent).toBe('décembre 2026');
    await screen.findAllByRole('button', { name: /Séminaire/ });
    for (const day of ['mardi 8', 'mercredi 9', 'jeudi 10']) {
      expect(
        within(dayCell(`${day} décembre 2026`)).getByRole('button', { name: /Séminaire/ }),
      ).toBeTruthy();
    }
    expect(
      within(dayCell('vendredi 11 décembre 2026')).queryByRole('button', { name: /Séminaire/ }),
    ).toBeNull();
    for (const day of ['lundi 14', 'mardi 15']) {
      expect(
        within(dayCell(`${day} décembre 2026`)).getByRole('button', { name: /Garde de nuit/ }),
      ).toBeTruthy();
    }
    expect(
      within(dayCell('lundi 21 décembre 2026')).queryByRole('button', { name: /Fin à minuit/ }),
    ).toBeNull();
    expect(dayCell('lundi 30 novembre 2026').className).toContain('text-muted');
  });

  it('says when the period has too many events to show them all', async () => {
    openCalendar('/calendar?view=month&date=2026-12-08', [DENTIST], true);
    expect(await screen.findByText(/Trop d'événements sur cette période/)).toBeTruthy();
  });

  it('says when the period has no event', async () => {
    openCalendar('/calendar?view=day&date=2026-12-25', []);
    expect(await screen.findByText('Aucun événement sur cette période.')).toBeTruthy();
  });

  it('warns that the calendar may be stale when offline', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    try {
      openCalendar('/calendar?view=week&date=2026-12-08');
      expect(await screen.findByText(/Vous êtes hors ligne/)).toBeTruthy();
    } finally {
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
    }
  });

  it('moves to the previous, next and current period with the keyboard only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-03-16T09:00:00Z'));
    const user = userEvent.setup();
    openCalendar('/calendar?view=week&date=2026-12-08');
    expect((await period()).textContent).toMatch(/^7\s?–\s?13 déc\. 2026$/);
    await tabTo(user, 'Période suivante');
    await user.keyboard('{Enter}');
    await waitFor(async () => {
      expect((await period()).textContent).toMatch(/^14\s?–\s?20 déc\. 2026$/);
    });
    await tabTo(user, 'Période précédente');
    await user.keyboard('{Enter}');
    await user.keyboard('{Enter}');
    await waitFor(async () => {
      expect((await period()).textContent).toMatch(/^30 nov\.\s?–\s?6 déc\. 2026$/);
    });
    await tabTo(user, "Aujourd'hui");
    await user.keyboard('{Enter}');
    await waitFor(async () => {
      expect((await period()).textContent).toMatch(/^15\s?–\s?21 mars 2027$/);
    });
  });

  it('opens the day view by default under 640 px', async () => {
    Object.assign(window, {
      matchMedia: (query: string) => ({
        matches: query === '(max-width: 639px)',
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }),
    });
    openCalendar('/calendar?date=2026-12-08');
    expect((await period()).textContent).toBe('mardi 8 décembre 2026');
    expect(screen.getByRole('button', { name: 'Jour' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('goes to the day view from a day of the month view', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=month&date=2026-12-08');
    await user.click(
      await within(await screen.findByRole('main')).findByRole('button', {
        name: 'jeudi 24 décembre 2026',
      }),
    );
    expect((await period()).textContent).toBe('jeudi 24 décembre 2026');
  });

  it('refreshes the occurrences when the tab is shown again', async () => {
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08').view;
    await screen.findByRole('button', { name: /Dentiste/ });
    const before = vi.mocked(api.listOccurrences).mock.calls.length;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => {
      expect(vi.mocked(api.listOccurrences).mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('has no axe violation in the month and week views', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=month&date=2026-12-08');
    await screen.findByRole('button', { name: /Dentiste/ });
    expect(await axeViolations()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Semaine' }));
    await screen.findByRole('region', { name: /déc\. 2026/ });
    expect(await axeViolations()).toEqual([]);
  });

  it('is in the application launcher', async () => {
    renderApp();
    await screen.findByRole('navigation', { name: 'Applications' });
    expect(screen.getByRole('link', { name: 'Agenda' }).getAttribute('href')).toBe('/calendar');
  });
});

describe('calendar: events', () => {
  it('shows the description as text, never as markup', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Dentiste' });
    expect(await within(dialog).findByText(DENTIST_EVENT.description ?? '')).toBeTruthy();
    expect(within(dialog).getByText('Cabinet du Dr Martin')).toBeTruthy();
    // L'agenda est nommé : la couleur seule ne suffit pas (WCAG 1.4.1).
    expect(within(dialog).getByText('Personnel')).toBeTruthy();
    expect(dialog.querySelector('script, img')).toBeNull();
  });

  it('changes only the text of a series created elsewhere', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08', [
      occurrence({
        eventId: 'ev2',
        title: 'Réunion hebdo',
        start: '2026-12-09T09:00:00',
        end: '2026-12-09T10:00:00',
        recurring: true,
      }),
    ]);
    await user.click(await screen.findByRole('button', { name: /Réunion hebdo/ }));
    let dialog = await screen.findByRole('dialog', { name: 'Réunion hebdo' });
    expect(await within(dialog).findByText(fr.calendar.details.series)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Modifier' }));
    await user.click(within(dialog).getByRole('button', { name: 'Toute la série' }));
    dialog = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    expect(within(dialog).getByText(fr.calendar.form.fixedDates)).toBeTruthy();
    expect(within(dialog).queryByRole('group', { name: 'Début' })).toBeNull();
    expect(within(dialog).queryByLabelText('Répétition')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Ajouter un rappel' })).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Lieu'), 'Salle 2');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev2', { location: 'Salle 2' });
    });
  });

  it('creates an event in the time zone of the browser', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Nouvel événement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.type(within(dialog).getByLabelText('Titre'), 'Dentiste');
    const start = within(dialog).getByRole('group', { name: 'Début' });
    const end = within(dialog).getByRole('group', { name: 'Fin' });
    expect(within(start).getByLabelText<HTMLInputElement>('Date').value).toBe('2026-12-08');
    fireEvent.change(within(start).getByLabelText('Heure'), { target: { value: '10:00' } });
    fireEvent.change(within(end).getByLabelText('Heure'), { target: { value: '11:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createEvent).toHaveBeenCalledWith({
        calendarId: 'cal-a',
        title: 'Dentiste',
        start: '2026-12-08T10:00',
        end: '2026-12-08T11:00',
        allDay: false,
        timeZone: VIEWER_TZ,
        uid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(await screen.findByText('Événement enregistré.')).toBeTruthy();
  });

  it('asks for a title before sending anything, and puts the focus back on it', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Nouvel événement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Indiquez un titre.')).toBeTruthy();
    const title = within(dialog).getByLabelText('Titre');
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(title);
    expect(api.createEvent).not.toHaveBeenCalled();
  });

  it('refuses an end before the start with a translated message', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Nouvel événement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.type(within(dialog).getByLabelText('Titre'), 'Dentiste');
    const start = within(dialog).getByRole('group', { name: 'Début' });
    const end = within(dialog).getByRole('group', { name: 'Fin' });
    fireEvent.change(within(start).getByLabelText('Heure'), { target: { value: '10:00' } });
    fireEvent.change(within(end).getByLabelText('Heure'), { target: { value: '09:30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('La fin doit être après le début.')).toBeTruthy();
    expect(within(end).getByLabelText('Heure').getAttribute('aria-invalid')).toBe('true');
    expect(api.createEvent).not.toHaveBeenCalled();
  });

  it('creates a whole-day event, its last day included', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Nouvel événement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.type(within(dialog).getByLabelText('Titre'), 'Réveillon');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Journée entière' }));
    const start = within(dialog).getByRole('group', { name: 'Début' });
    const end = within(dialog).getByRole('group', { name: 'Fin' });
    expect(within(start).queryByLabelText('Heure')).toBeNull();
    fireEvent.change(within(start).getByLabelText('Date'), { target: { value: '2026-12-24' } });
    fireEvent.change(within(end).getByLabelText('Date'), { target: { value: '2026-12-24' } });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ start: '2026-12-24', end: '2026-12-25', allDay: true }),
      );
    });
  });

  it('writes only what changed', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const details = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(await within(details).findByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    const title = within(dialog).getByLabelText('Titre');
    await user.clear(title);
    await user.type(title, 'Dentiste (contrôle)');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', { title: 'Dentiste (contrôle)' });
    });
  });

  it('sends the whole timing, in the event time zone, when a time changes', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const details = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(await within(details).findByRole('button', { name: 'Modifier' }));
    const dialog = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    const end = within(dialog).getByRole('group', { name: 'Fin' });
    fireEvent.change(within(end).getByLabelText('Heure'), { target: { value: '12:00' } });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', {
        start: '2026-12-08T10:00',
        end: '2026-12-08T12:00',
        allDay: false,
        timeZone: 'Europe/Paris',
      });
    });
  });

  it('deletes an event after a confirmation', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(await within(dialog).findByRole('button', { name: 'Supprimer' }));
    expect(document.activeElement).toBe(
      within(dialog).getByRole('button', { name: 'Oui, supprimer' }),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Supprimer' }));
    expect(api.deleteEvent).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Supprimer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Oui, supprimer' }));
    await waitFor(() => {
      expect(api.deleteEvent).toHaveBeenCalledWith('ev1');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // Le focus revient sur la période, pas sur la pastille disparue.
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2 }));
    expect(await screen.findByText('Événement supprimé.')).toBeTruthy();
  });
});

const WEEKLY = {
  frequency: 'weekly',
  interval: 1,
  weekdays: ['tu'],
  firstDay: 'mo',
  count: null,
  until: null,
};

async function newEvent(user: UserEvent, title: string) {
  const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
  await user.click(await screen.findByRole('button', { name: 'Nouvel événement' }));
  const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
  await user.type(within(dialog).getByLabelText('Titre'), title);
  const save = () => user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
  const sent = async (part: object) => {
    await save();
    await waitFor(() => {
      expect(api.createEvent).toHaveBeenCalledWith(expect.objectContaining(part));
    });
  };
  return { api, dialog, save, sent };
}

/** Identifiant de la date ouverte, distinct de celui de sa série. */
const ONE = DENTIST.occurrenceId;

/** Ouvre le détail d'une occurrence, puis son formulaire ; celui de toute la série si c'en est une. */
async function openEvent(user: UserEvent, event: Partial<CalendarEvent>) {
  const whole = { ...DENTIST_EVENT, ...event };
  const calendar = openCalendar('/calendar?view=week&date=2026-12-08', [
    { ...DENTIST, title: whole.title, recurring: whole.recurring, timeZone: whole.timeZone },
  ]);
  calendar.events.set('ev1', whole);
  calendar.events.set(ONE, { ...whole, id: ONE, single: true, recurrence: null });
  await user.click(await screen.findByRole('button', { name: new RegExp(whole.title) }));
  const details = await screen.findByRole('dialog', { name: whole.title });
  const edit = async () => {
    await user.click(await within(details).findByRole('button', { name: /^Modifier/ }));
    if (whole.recurring) {
      await user.click(within(details).getByRole('button', { name: 'Toute la série' }));
    }
    return screen.findByRole('dialog', { name: "Modifier l'événement" });
  };
  return { ...calendar, details, edit };
}

describe('calendar: recurrence form', () => {
  const openForm = async (user: UserEvent) => {
    const form = await newEvent(user, 'Yoga');
    await user.selectOptions(within(form.dialog).getByLabelText('Répétition'), 'weekly');
    return form;
  };

  it('repeats an event until a day, that day included', async () => {
    const user = userEvent.setup();
    const { api, dialog, save, sent } = await openForm(user);
    await user.selectOptions(within(dialog).getByLabelText('S’arrête'), 'until');
    await save();
    expect(await within(dialog).findByText(fr.calendar.form.untilInvalid)).toBeTruthy();
    // Un autre choix de fin efface l'erreur du précédent.
    await user.selectOptions(within(dialog).getByLabelText('S’arrête'), 'count');
    expect(within(dialog).queryByText(fr.calendar.form.untilInvalid)).toBeNull();
    await user.selectOptions(within(dialog).getByLabelText('S’arrête'), 'until');
    const until = within(dialog).getByLabelText('Dernier jour');
    fireEvent.change(until, { target: { value: '2026-12-07' } });
    await save();
    expect(await within(dialog).findByText(fr.calendar.form.untilBeforeStart)).toBeTruthy();
    expect(api.createEvent).not.toHaveBeenCalled();
    fireEvent.change(until, { target: { value: '2027-01-26' } });
    await sent({ recurrence: { ...WEEKLY, until: '2027-01-26' } });
  });

  it('repeats without an end', async () => {
    const user = userEvent.setup();
    const { sent } = await openForm(user);
    expect(await axeViolations()).toEqual([]);
    await sent({ recurrence: WEEKLY });
  });

  it('repeats every two weeks, on several days, ten times', async () => {
    const user = userEvent.setup();
    const { api, dialog, save, sent } = await openForm(user);
    const days = within(dialog).getByRole('group', { name: 'Jours' });
    // Le jour du début en fait toujours partie, et suit la date.
    const tuesday = within(days).getByRole<HTMLInputElement>('checkbox', { name: 'mardi' });
    expect([tuesday.checked, tuesday.disabled]).toEqual([true, true]);
    await user.click(within(days).getByRole('checkbox', { name: 'jeudi' }));
    const every = within(dialog).getByLabelText('Toutes les … semaines');
    await user.clear(every);
    await save();
    expect(await within(dialog).findByText(fr.calendar.form.intervalInvalid)).toBeTruthy();
    expect(document.activeElement).toBe(every);
    expect(api.createEvent).not.toHaveBeenCalled();
    await user.type(every, '2');
    await user.selectOptions(within(dialog).getByLabelText('S’arrête'), 'count');
    const count = within(dialog).getByLabelText('Nombre de fois');
    await user.clear(count);
    await user.type(count, '10');
    await sent({
      recurrence: {
        frequency: 'weekly',
        interval: 2,
        weekdays: ['tu', 'th'],
        firstDay: 'mo',
        count: 10,
        until: null,
      },
    });
  });

  it('takes the new day of the start in the days', async () => {
    const user = userEvent.setup();
    const { dialog, sent } = await openForm(user);
    const start = within(dialog).getByRole('group', { name: 'Début' });
    const end = within(dialog).getByRole('group', { name: 'Fin' });
    fireEvent.change(within(end).getByLabelText('Date'), { target: { value: '2026-12-09' } });
    fireEvent.change(within(start).getByLabelText('Date'), { target: { value: '2026-12-09' } });
    await sent({ recurrence: { ...WEEKLY, weekdays: ['we'] } });
  });

  it('says a rich repetition in full, and sends only its new end', async () => {
    const user = userEvent.setup();
    const { api, details, edit } = await openEvent(user, {
      recurring: true,
      recurrence: {
        frequency: 'weekly',
        interval: 2,
        weekdays: ['tu', 'th'],
        firstDay: 'mo',
        count: 10,
        until: null,
      },
    });
    expect(
      await within(details).findByText('Toutes les 2 semaines, mardi et jeudi, 10 fois.'),
    ).toBeTruthy();
    const form = await edit();
    await user.selectOptions(within(form).getByLabelText('S’arrête'), 'never');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', {
        recurrence: {
          frequency: 'weekly',
          interval: 2,
          weekdays: ['tu', 'th'],
          firstDay: 'mo',
          count: null,
          until: null,
        },
      });
    });
  });
});

describe('calendar: one date of a series', () => {
  const series = { recurring: true, recurrence: WEEKLY as CalendarEvent['recurrence'] };

  it('asks which one to change, and changes this date only', async () => {
    const user = userEvent.setup();
    const { api, details } = await openEvent(user, series);
    expect(await within(details).findByText('Toutes les semaines.')).toBeTruthy();
    const edit = within(details).getByRole('button', { name: 'Modifier' });
    await user.click(edit);
    const one = within(details).getByRole('button', { name: 'Cette date' });
    expect(document.activeElement).toBe(one);
    expect(await axeViolations()).toEqual([]);
    await user.click(within(details).getByRole('button', { name: 'Annuler' }));
    expect(document.activeElement).toBe(within(details).getByRole('button', { name: 'Modifier' }));
    await user.click(within(details).getByRole('button', { name: 'Modifier' }));
    await user.click(within(details).getByRole('button', { name: 'Cette date' }));
    const form = await screen.findByRole('dialog', { name: 'Modifier cette date' });
    expect(within(form).getByText(fr.calendar.form.oneDate)).toBeTruthy();
    // Répétition, rappels et journée entière sont ceux de la série.
    expect(within(form).queryByLabelText('Répétition')).toBeNull();
    expect(within(form).queryByRole('button', { name: 'Ajouter un rappel' })).toBeNull();
    expect(within(form).queryByLabelText('Journée entière')).toBeNull();
    fireEvent.change(
      within(within(form).getByRole('group', { name: 'Fin' })).getByLabelText('Heure'),
      { target: { value: '12:00' } },
    );
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith(ONE, {
        start: '2026-12-08T10:00',
        end: '2026-12-08T12:00',
        allDay: false,
        timeZone: 'Europe/Paris',
      });
    });
  });

  it('shows what this date alone says', async () => {
    const user = userEvent.setup();
    const { api, events } = openCalendar('/calendar?view=week&date=2026-12-08', [
      { ...DENTIST, recurring: true },
    ]);
    events.set('ev1', { ...DENTIST_EVENT, ...series });
    events.set(ONE, { ...DENTIST_EVENT, id: ONE, single: true, location: 'Ailleurs' });
    await user.click(await screen.findByRole('button', { name: /Dentiste/ }));
    expect(await screen.findByText('Ailleurs')).toBeTruthy();
    expect(screen.queryByText('Cabinet du Dr Martin')).toBeNull();
    expect(api.getEvent).toHaveBeenCalledWith(ONE);
  });

  it.each([
    ['Cette date', ONE, 'Date supprimée.'],
    ['Toute la série', 'ev1', 'Événement supprimé.'],
  ])('deletes « %s »', async (choice, id, said) => {
    const user = userEvent.setup();
    const { api, details } = await openEvent(user, series);
    await user.click(await within(details).findByRole('button', { name: 'Supprimer' }));
    expect(within(details).getByText(/y compris les dates passées/)).toBeTruthy();
    expect(api.deleteEvent).not.toHaveBeenCalled();
    await user.click(within(details).getByRole('button', { name: choice }));
    await waitFor(() => {
      expect(api.deleteEvent).toHaveBeenCalledWith(id);
    });
    expect(await screen.findByText(said)).toBeTruthy();
  });

  it('asks before putting changed dates back in line with the series', async () => {
    const user = userEvent.setup();
    const { api, refuse, edit } = await openEvent(user, series);
    refuse(new ApiError(409, '/problems/changed-dates'));
    const form = await edit();
    await user.selectOptions(within(form).getByLabelText('Répétition'), 'daily');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(form).findByText(fr.problems['changed-dates'])).toBeTruthy();
    // Un autre changement : la question se pose de nouveau.
    await user.type(within(form).getByLabelText('Lieu'), ' 2');
    expect(within(form).queryByText(fr.problems['changed-dates'])).toBeNull();
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await user.click(await within(form).findByRole('button', { name: 'Enregistrer quand même' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenLastCalledWith(
        'ev1',
        expect.objectContaining({ location: 'Cabinet du Dr Martin 2', resetDates: true }),
      );
    });
    expect(api.updateEvent).toHaveBeenCalledTimes(3);
    expect(api.updateEvent).toHaveBeenNthCalledWith(
      2,
      'ev1',
      expect.not.objectContaining({ resetDates: true }),
    );
  });
});

describe('calendar: reminders', () => {
  it('adds reminders to a new event', async () => {
    const user = userEvent.setup();
    const { dialog, sent } = await newEvent(user, 'Train');
    const add = within(dialog).getByRole('button', { name: 'Ajouter un rappel' });
    await user.click(add);
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Rappel 1'));
    await user.click(add);
    await user.selectOptions(within(dialog).getByLabelText('Rappel 2'), '1 jour avant');
    expect(await axeViolations()).toEqual([]);
    await sent({ alerts: [10, 1440] });
  });

  it('says them, keeps an unusual one, and leaves those of other apps alone', async () => {
    const user = userEvent.setup();
    const { api, details, edit } = await openEvent(user, { alerts: [10, 75], otherAlerts: 1 });
    expect(await within(details).findByText('10 minutes avant')).toBeTruthy();
    expect(within(details).getByText('75 minutes avant')).toBeTruthy();
    expect(within(details).getByText(/1 autre rappel/)).toBeTruthy();
    const form = await edit();
    await user.click(within(form).getByRole('button', { name: 'Retirer le rappel 1' }));
    expect(within(form).getByLabelText<HTMLSelectElement>('Rappel 1').value).toBe('75');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', { alerts: [75] });
    });
  });

  it('offers a time of day for a whole-day event, and converts what was chosen', async () => {
    const user = userEvent.setup();
    const { dialog, sent } = await newEvent(user, 'Anniversaire');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter un rappel' }));
    await user.selectOptions(within(dialog).getByLabelText('Rappel 1'), '1 jour avant');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Journée entière' }));
    const reminder = within(dialog).getByLabelText<HTMLSelectElement>('Rappel 1');
    expect(reminder.selectedOptions[0]?.textContent).toBe('La veille à 9:00');
    await user.selectOptions(reminder, 'Le jour même à 9:00');
    await sent({ alerts: [-540], allDay: true });
  });

  it('gives the reminders back when « Journée entière » was a mistake', async () => {
    const user = userEvent.setup();
    const { api, edit } = await openEvent(user, { alerts: [5, 30, 120] });
    const form = await edit();
    const allDay = within(form).getByRole('checkbox', { name: 'Journée entière' });
    await user.click(allDay);
    await user.click(allDay);
    await user.type(within(form).getByLabelText('Titre'), ' !');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', { title: 'Dentiste !' });
    });
  });

  it('stops offering reminders once every choice is taken', async () => {
    const user = userEvent.setup();
    const { dialog } = await newEvent(user, 'Congé');
    await user.click(within(dialog).getByRole('checkbox', { name: 'Journée entière' }));
    for (let i = 0; i < 4; i += 1) {
      await user.click(within(dialog).getByRole('button', { name: 'Ajouter un rappel' }));
    }
    expect(within(dialog).queryByRole('button', { name: 'Ajouter un rappel' })).toBeNull();
  });
});

describe('calendar: duplicate', () => {
  it('opens a new event with the same content, on the opened date and without its repetition', async () => {
    const user = userEvent.setup();
    const { api, details } = await openEvent(user, {
      title: 'Cours',
      timeZone: 'America/New_York',
      calendarId: 'cal-b',
      description: 'Salle 3',
      alerts: [30],
      otherAlerts: 1,
      recurring: true,
      recurrence: WEEKLY as CalendarEvent['recurrence'],
    });
    await user.click(await within(details).findByRole('button', { name: 'Dupliquer' }));
    const form = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect(within(form).getByLabelText<HTMLInputElement>('Titre').value).toBe('Cours');
    expect(
      within(form).getByText(/1 rappel réglé dans un autre logiciel n’est pas repris/),
    ).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    const local = Temporal.PlainDateTime.from(DENTIST.start)
      .toZonedDateTime(VIEWER_TZ)
      .withTimeZone('America/New_York')
      .toPlainDateTime();
    await waitFor(() => {
      expect(api.createEvent).toHaveBeenCalledWith({
        title: 'Cours',
        calendarId: 'cal-b',
        start: local.toString({ smallestUnit: 'minute' }),
        end: local.add({ hours: 1 }).toString({ smallestUnit: 'minute' }),
        allDay: false,
        timeZone: 'America/New_York',
        location: 'Cabinet du Dr Martin',
        description: 'Salle 3',
        alerts: [30],
        uid: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
      });
    });
    expect(api.updateEvent).not.toHaveBeenCalled();
  });
});

describe('calendar: search', () => {
  const result = (over: Partial<FoundEvent>): FoundEvent => ({
    ...DENTIST,
    location: null,
    recurrence: null,
    past: false,
    ...over,
  });

  it('shows what is coming, then the past, and goes to the day of a result', async () => {
    const user = userEvent.setup();
    const { api, find } = openCalendar('/calendar?view=week&date=2026-12-08');
    find([
      result({ location: 'Cabinet' }),
      result({
        eventId: 'ev2',
        occurrenceId: 'ev2',
        title: 'Dentiste hebdo',
        start: '2024-01-09T10:00:00',
        end: '2024-01-09T11:00:00',
        recurring: true,
        recurrence: { ...WEEKLY, until: '2024-03-05' } as FoundEvent['recurrence'],
        past: true,
      }),
    ]);
    await user.type(
      await screen.findByRole('searchbox', { name: 'Chercher un événement' }),
      'dent',
    );
    const coming = await screen.findByRole('region', { name: 'À venir' });
    expect(within(coming).getByRole('button', { name: /Dentiste.*Cabinet/ })).toBeTruthy();
    const past = screen.getByRole('region', { name: 'Passés' });
    expect(within(past).getByRole('button').textContent).toMatch(
      /À partir du mardi 9 janvier 2024.*Toutes les semaines, jusqu’au mardi 5 mars 2024/,
    );
    expect(screen.getByText('2 événements trouvés')).toBeTruthy();
    expect(api.searchEvents).toHaveBeenLastCalledWith({ query: 'dent', timeZone: VIEWER_TZ });
    expect(screen.queryByRole('button', { name: 'Semaine' })).toBeNull();
    expect(await axeViolations()).toEqual([]);

    await user.click(within(past).getByRole('button'));
    const dialog = await screen.findByRole('dialog', { name: 'Dentiste hebdo' });
    await user.click(await within(dialog).findByRole('button', { name: 'Voir dans l’agenda' }));
    expect((await period()).textContent).toMatch(/^8\s?–\s?14 janv\. 2024$/);
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
    expect(document.activeElement).toBe(await period());
  });

  it('shows a hidden calendar again to go to its event', async () => {
    const user = userEvent.setup();
    const { find } = openCalendar('/calendar?view=week&date=2026-12-08');
    find([result({})]);
    const box = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Personnel' });
    await user.click(box);
    expect(box.checked).toBe(false);
    await user.type(screen.getByRole('searchbox'), 'dent');
    const coming = await screen.findByRole('region', { name: 'À venir' });
    await user.click(within(coming).getByRole('button'));
    const dialog = await screen.findByRole('dialog', { name: 'Dentiste' });
    await user.click(await within(dialog).findByRole('button', { name: 'Voir dans l’agenda' }));
    expect(box.checked).toBe(true);
  });

  it('says when nothing matches, and when some results are missing', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    const field = await screen.findByRole('searchbox', { name: 'Chercher un événement' });
    await user.type(field, 'zz');
    expect(await screen.findByText(fr.calendar.search.none)).toBeTruthy();
    vi.mocked(api.searchEvents as ApiClient['searchEvents']).mockResolvedValue({
      items: [result({})],
      truncated: true,
    });
    await user.type(field, 'z');
    expect(await screen.findByText(fr.calendar.search.truncated)).toBeTruthy();
    await user.clear(field);
    expect(await screen.findByRole('button', { name: 'Semaine' })).toBeTruthy();
  });
});

describe('calendar: calendars', () => {
  it('hides a calendar, and puts a new event in one that shows', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await screen.findByRole('button', { name: /Dentiste/ });
    await user.click(screen.getByRole('checkbox', { name: 'Personnel' }));
    expect(screen.queryByRole('button', { name: /Dentiste/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Nouvel événement' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    await user.type(within(dialog).getByLabelText('Titre'), 'Point');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createEvent).toHaveBeenCalledWith(
        expect.objectContaining({ calendarId: 'cal-b' }),
      );
    });
  });

  it('still hides it after a reload', async () => {
    const user = userEvent.setup();
    const storage = memoryStorage();
    const open = () =>
      renderApp({
        path: '/calendar?view=week&date=2026-12-08',
        api: fakeCalendar().api,
        preferences: createPreferences(storage),
      });
    const first = open();
    await user.click(await screen.findByRole('checkbox', { name: 'Personnel' }));
    first.unmount();
    const second = open();
    const box = await screen.findByRole('checkbox', { name: 'Personnel' });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole('button', { name: /Dentiste/ })).toBeNull();
    await user.click(box);
    second.unmount();
    open();
    expect(await screen.findByRole('button', { name: /Dentiste/ })).toBeTruthy();
  });

  it('downloads a calendar under its name, or says why not', async () => {
    const user = userEvent.setup();
    const files: Blob[] = [];
    const names: string[] = [];
    URL.createObjectURL = (file) => {
      files.push(file as Blob);
      return 'blob:ics';
    };
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(
      await screen.findByRole('button', { name: 'Modifier l’agenda « Personnel »' }),
    );
    const dialog = await screen.findByRole('dialog', { name: "Modifier l'agenda" });
    const download = within(dialog).getByRole('button', { name: 'Télécharger (.ics)' });
    await user.click(download);
    await screen.findByText('Agenda téléchargé.');
    expect(api.exportCalendar).toHaveBeenCalledWith('cal-a');
    expect(names).toEqual(['Personnel.ics']);
    expect(await files[0]?.text()).toContain('BEGIN:VCALENDAR');
    expect(await axeViolations()).toEqual([]);

    vi.mocked(api.exportCalendar as ApiClient['exportCalendar']).mockRejectedValueOnce(
      new ApiError(409, '/problems/ambiguous-calendar'),
    );
    await user.click(download);
    expect((await within(dialog).findByRole('alert')).textContent).toContain('renommez-en un');
    expect(files).toHaveLength(1);
    click.mockRestore();
  });

  it('creates a calendar, and changes only the colour of another', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Nouvel agenda' }));
    let dialog = await screen.findByRole('dialog', { name: 'Nouvel agenda' });
    expect(within(dialog).queryByRole('button', { name: 'Télécharger (.ics)' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Nom'));
    await user.type(within(dialog).getByLabelText('Nom'), ' Club ');
    expect(await axeViolations()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.createCalendar).toHaveBeenCalledWith({ name: 'Club', color: '#1f5fbf' });
    });
    await user.click(screen.getByRole('button', { name: 'Modifier l’agenda « Travail »' }));
    dialog = await screen.findByRole('dialog', { name: "Modifier l'agenda" });
    await user.click(within(dialog).getByRole('radio', { name: 'Vert' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(api.updateCalendar).toHaveBeenCalledWith('cal-b', { color: '#2e7d32' });
    });
  });
});

describe('calendar: mouse', () => {
  /** Une journée de 1440 px de haut (une minute par pixel), des colonnes de 100 px. */
  const layOut = () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const columns = [...document.querySelectorAll('[data-column]')];
      const at = columns.indexOf(this);
      return at === -1 ? new DOMRect() : new DOMRect(at * 100, 0, 100, 1440);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const drag = (from: Element, start: [number, number], end: [number, number]) => {
    const at = ([clientX, clientY]: [number, number]) => ({
      clientX,
      clientY,
      button: 0,
      buttons: 1,
      detail: 1,
      pointerType: 'mouse',
    });
    fireEvent.pointerDown(from, at(start));
    fireEvent.pointerMove(from, at(end));
    fireEvent.pointerUp(from, at(end));
    fireEvent.click(from, at(end));
  };

  it('creates an event on the slot that was clicked or drawn', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=week&date=2026-12-08');
    await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    // Mercredi 9, de 14 h à 15 h 30.
    drag(column('2026-12-09'), [250, 14 * 60], [250, 15 * 60 + 28]);
    let dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    const value = (group: string, label: string) =>
      within(within(dialog).getByRole('group', { name: group })).getByLabelText<HTMLInputElement>(
        label,
      ).value;
    expect([value('Début', 'Date'), value('Début', 'Heure'), value('Fin', 'Heure')]).toEqual([
      '2026-12-09',
      '14:00',
      '15:30',
    ]);
    await user.click(within(dialog).getByRole('button', { name: 'Annuler' }));
    fireEvent.click(column('2026-12-10'), { clientX: 350, clientY: 8 * 60 + 40, detail: 1 });
    dialog = await screen.findByRole('dialog', { name: 'Nouvel événement' });
    expect([value('Début', 'Date'), value('Début', 'Heure'), value('Fin', 'Heure')]).toEqual([
      '2026-12-10',
      '08:30',
      '09:30',
    ]);
  });

  it('moves an event in its own time zone, without opening it, then undoes it', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08', [
      { ...DENTIST, timeZone: 'America/New_York' },
    ]);
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    drag(chip, [150, 10 * 60 + 10], [250, 12 * 60 + 10]);
    expect(screen.queryByRole('dialog')).toBeNull();
    // La pastille est déjà à sa nouvelle place.
    expect(screen.getByRole('button', { name: /Dentiste/ }).textContent).toContain('12:00');
    const zoned = (local: string) =>
      Temporal.PlainDateTime.from(local)
        .toZonedDateTime(VIEWER_TZ)
        .withTimeZone('America/New_York')
        .toPlainDateTime()
        .toString({ smallestUnit: 'second' });
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev1', {
        start: zoned('2026-12-09T12:00'),
        end: zoned('2026-12-09T13:00'),
      });
    });
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenLastCalledWith('ev1', {
        start: zoned('2026-12-08T10:00'),
        end: zoned('2026-12-08T11:00'),
      });
    });
  });

  it('stretches an event by its lower edge, and drops the gesture on Escape', async () => {
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    const edge = () => document.querySelector('[data-resize]') as Element;
    fireEvent.pointerDown(edge(), { clientX: 150, clientY: 660, button: 0, pointerType: 'mouse' });
    fireEvent.pointerMove(edge(), { clientX: 150, clientY: 720, buttons: 1, pointerType: 'mouse' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerUp(edge(), { clientX: 150, clientY: 720, pointerType: 'mouse' });
    expect(api.updateEvent).not.toHaveBeenCalled();
    drag(edge(), [150, 660], [150, 720]);
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledTimes(1);
    });
    expect(chip).toBeTruthy();
  });

  it('puts the event back and says why when the server refuses', async () => {
    const { refuse } = openCalendar('/calendar?view=week&date=2026-12-08');
    refuse(new ApiError(503, '/problems/unavailable'));
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    drag(chip, [150, 610], [150, 730]);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dentiste/ }).textContent).toContain('10:00');
  });

  it('no longer offers to undo a move once the event has changed otherwise', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    drag(chip, [150, 610], [150, 730]);
    await screen.findByRole('button', { name: fr.common.undo.action });
    await user.click(screen.getByRole('button', { name: /Dentiste/ }));
    await user.click(await screen.findByRole('button', { name: 'Modifier' }));
    const form = await screen.findByRole('dialog', { name: "Modifier l'événement" });
    await user.type(within(form).getByLabelText('Titre'), ' bis');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.queryByRole('button', { name: fr.common.undo.action })).toBeNull();
    expect(api.updateEvent).toHaveBeenCalledTimes(2);
  });

  it('undoes to the hours the server had, not to a move it refused', async () => {
    const user = userEvent.setup();
    const { api, hold } = openCalendar('/calendar?view=week&date=2026-12-08', [
      { ...DENTIST, timeZone: VIEWER_TZ },
    ]);
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    const refuseFirst = hold();
    drag(chip, [150, 610], [150, 730]);
    drag(screen.getByRole('button', { name: /Dentiste/ }), [150, 730], [150, 790]);
    refuseFirst(new ApiError(503, '/problems/unavailable'));
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenLastCalledWith('ev1', {
        start: '2026-12-08T10:00:00',
        end: '2026-12-08T11:00:00',
      });
    });
  });

  it('forgets a press whose button was let go outside, and swallows no later click', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    const mouse = { clientX: 150, clientY: 610, button: 0, pointerType: 'mouse' };
    fireEvent.pointerDown(chip, { ...mouse, buttons: 1 });
    fireEvent.pointerMove(chip, { ...mouse, clientY: 730, buttons: 0 });
    fireEvent.pointerUp(chip, { ...mouse, clientY: 730 });
    expect(api.updateEvent).not.toHaveBeenCalled();
    // Un geste coupé par le navigateur, puis la touche Entrée (un clic sans souris).
    fireEvent.pointerDown(chip, { ...mouse, buttons: 1 });
    fireEvent.pointerMove(chip, { ...mouse, clientY: 730, buttons: 1 });
    fireEvent.pointerCancel(chip, mouse);
    chip.focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Dentiste' })).toBeTruthy();
  });

  it('does not drag an event without duration: the API would refuse it', async () => {
    openCalendar('/calendar?view=month&date=2026-12-08', [{ ...DENTIST, end: DENTIST.start }]);
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    expect(chip.getAttribute('draggable')).toBe('false');
  });

  it('moves one date of a series, and says so', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08', [
      { ...DENTIST, recurring: true, timeZone: VIEWER_TZ },
    ]);
    const chip = await screen.findByRole('button', { name: /Dentiste/ });
    layOut();
    drag(chip, [150, 610], [150, 730]);
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith(DENTIST.occurrenceId, {
        start: '2026-12-08T12:00:00',
        end: '2026-12-08T13:00:00',
      });
    });
    expect(await screen.findByText(/« Dentiste », cette date seulement :/)).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: fr.common.undo.action }));
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenLastCalledWith(DENTIST.occurrenceId, {
        start: '2026-12-08T10:00:00',
        end: '2026-12-08T11:00:00',
      });
    });
  });

  it('moves nothing by touch', async () => {
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08', [
      occurrence({ title: 'Libre', start: '2026-12-10T10:00:00', end: '2026-12-10T11:00:00' }),
    ]);
    const free = await screen.findByRole('button', { name: /Libre/ });
    layOut();
    fireEvent.pointerDown(free, { clientX: 350, clientY: 610, button: 0, pointerType: 'touch' });
    fireEvent.pointerMove(free, { clientX: 350, clientY: 730, pointerType: 'touch' });
    fireEvent.pointerUp(free, { clientX: 350, clientY: 730, pointerType: 'touch' });
    expect(api.updateEvent).not.toHaveBeenCalled();
  });

  it('moves an event to another day of the month, by the day it was taken from', async () => {
    const { api } = openCalendar('/calendar?view=month&date=2026-12-08', [
      occurrence({
        eventId: 'ev3',
        title: 'Salon',
        start: '2026-12-08',
        end: '2026-12-11',
        allDay: true,
        timeZone: null,
      }),
    ]);
    const chips = await screen.findAllByRole('button', { name: /Salon/ });
    const data = new Map<string, string>();
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
    };
    fireEvent.dragStart(chips[1] as Element, { dataTransfer });
    fireEvent.drop(dayCell('mercredi 16 décembre 2026'), { dataTransfer });
    await waitFor(() => {
      expect(api.updateEvent).toHaveBeenCalledWith('ev3', {
        start: '2026-12-15',
        end: '2026-12-18',
      });
    });
  });
});

describe('calendar: list and time line', () => {
  it('walks the small month with the arrows, from a single tab stop', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=day&date=2026-12-30');
    const mini = within(await screen.findByRole('group', { name: 'Aller à un jour' }));
    const stops = () =>
      mini.getAllByRole('button').filter((b) => b.tabIndex === 0 && b.closest('td'));
    expect(stops()).toHaveLength(1);
    stops()[0]?.focus();
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement?.getAttribute('aria-label')).toBe('mercredi 6 janvier 2027');
    expect(stops()).toHaveLength(1);
    await user.keyboard('{ArrowLeft}{Enter}');
    expect((await period()).textContent).toBe('mardi 5 janvier 2027');
  });

  it('lists the coming events once each, under their first day', async () => {
    openCalendar('/calendar?view=list&date=2026-12-08', [
      DENTIST,
      occurrence({
        title: 'Salon',
        start: '2026-12-09',
        end: '2026-12-12',
        allDay: true,
        timeZone: null,
      }),
    ]);
    expect(await screen.findAllByRole('heading', { level: 3 })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: /Salon/ })).toHaveLength(1);
    expect(await axeViolations()).toEqual([]);
  });

  it('goes to a day from the small month, in the same view', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=day&date=2026-12-08');
    const mini = within(await screen.findByRole('group', { name: 'Aller à un jour' }));
    await user.click(mini.getByRole('button', { name: 'Mois suivant' }));
    await user.click(mini.getByRole('button', { name: 'mardi 5 janvier 2027' }));
    expect((await period()).textContent).toBe('mardi 5 janvier 2027');
    expect(screen.getByRole('button', { name: 'Jour' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('draws the current time on today only', async () => {
    openCalendar('/calendar?view=week');
    await waitFor(() => {
      expect(document.querySelectorAll('[data-now]')).toHaveLength(1);
    });
    expect(document.querySelector('[data-now]')?.closest('[data-column]')).toBe(
      column(Temporal.Now.plainDateISO().toString()),
    );
  });
});

describe('calendar: import', () => {
  it('imports an .ics file and shows what was imported, present or refused', async () => {
    const user = userEvent.setup();
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Importer un fichier .ics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importer un fichier .ics' });
    const file = new File(['BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n'], 'google.ics', {
      type: 'text/calendar',
    });
    await user.upload(within(dialog).getByLabelText('Fichier .ics'), file);
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    await waitFor(() => {
      expect(api.importCalendar).toHaveBeenCalledWith(file, 'cal-a');
    });
    expect(await within(dialog).findByText('2 événements importés')).toBeTruthy();
    expect(within(dialog).getByText('1 déjà présent')).toBeTruthy();
    expect(within(dialog).getByText('1 refusé')).toBeTruthy();
    expect(within(dialog).getByText('Un événement refusé : plus de 20 participants')).toBeTruthy();
  });

  it('asks to unzip a Google export instead of sending it', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { api } = openCalendar('/calendar?view=week&date=2026-12-08');
    await user.click(await screen.findByRole('button', { name: 'Importer un fichier .ics' }));
    const dialog = await screen.findByRole('dialog', { name: 'Importer un fichier .ics' });
    const zip = new File(['PK\u0003\u0004'], 'export.zip', { type: 'application/zip' });
    await user.upload(within(dialog).getByLabelText('Fichier .ics'), zip);
    await user.click(within(dialog).getByRole('button', { name: 'Importer' }));
    expect(await within(dialog).findByText(/décompressez/)).toBeTruthy();
    expect(api.importCalendar).not.toHaveBeenCalled();
  });
});

describe('birthdays of the contacts', () => {
  const LEA = { contactId: 'c7', name: 'Léa Durand', birthday: '1985-12-08' };
  const TITLE = 'Léa Durand, anniversaire (41 ans)';
  const open = (path: string, setup?: (api: Partial<ApiClient>) => void) => {
    const { api } = fakeCalendar();
    api.listContactBirthdays = vi.fn(() => Promise.resolve([LEA]));
    setup?.(api);
    const storage = memoryStorage();
    renderApp({ path, api, preferences: createPreferences(storage) });
    return { api, storage, user: userEvent.setup() };
  };
  const chip = () => screen.findByRole('button', { name: /^Léa Durand, anniversaire \(41 ans\)/ });

  it.each(['month', 'week', 'day', 'list'])('shows them in the %s view', async (view) => {
    open(`/calendar?view=${view}&date=2026-12-08`);
    // Lu avec le nom de son agenda : la couleur ne suffit pas.
    expect((await chip()).textContent).toContain('Anniversaires');
  });

  it('opens a card that only reads, with the way to the contact', async () => {
    const { user } = open('/calendar?view=month&date=2026-12-08');
    await user.click(await chip());
    const dialog = within(await screen.findByRole('dialog', { name: TITLE }));
    expect(dialog.getByText('mardi 8 décembre 2026')).toBeTruthy();
    expect(dialog.getByText('8 décembre 1985')).toBeTruthy();
    expect(dialog.getByRole('link', { name: 'Ouvrir la fiche' }).getAttribute('href')).toBe(
      '/contacts/c7',
    );
    for (const name of ['Modifier', 'Supprimer', 'Dupliquer']) {
      expect(dialog.queryByRole('button', { name })).toBeNull();
    }
    expect(await axeViolations()).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('never moves', async () => {
    open('/calendar?view=month&date=2026-12-08');
    expect((await chip()).getAttribute('draggable')).toBe('false');
  });

  it('hides them like a calendar, and remembers it', async () => {
    const { user, storage } = open('/calendar?view=month&date=2026-12-08');
    await chip();
    await user.click(screen.getByRole('checkbox', { name: 'Anniversaires' }));
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(createPreferences(storage).hiddenCalendars('kc-alice')).toEqual([':birthdays']);
    // Ni renommer ni recolorer : ce n'est pas un agenda enregistré.
    expect(
      screen.queryByRole('button', { name: /Modifier l.agenda « Anniversaires »/ }),
    ).toBeNull();
  });

  it('does not read the contacts while they are hidden', async () => {
    const storage = memoryStorage();
    createPreferences(storage).hideCalendars('kc-alice', [':birthdays']);
    const { api } = fakeCalendar();
    renderApp({
      path: '/calendar?view=month&date=2026-12-08',
      api,
      preferences: createPreferences(storage),
    });
    expect(await screen.findByRole('button', { name: /Dentiste/ })).toBeTruthy();
    expect(api.listContactBirthdays).not.toHaveBeenCalled();
  });

  it('keeps the calendar usable when the contacts cannot be read', async () => {
    open('/calendar?view=month&date=2026-12-08', (api) => {
      api.listContactBirthdays = () => Promise.reject(new ApiError(503, '/problems/unavailable'));
    });
    expect(
      await screen.findByText(fr.calendar.birthdays.failed, {}, { timeout: 8000 }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dentiste/ })).toBeTruthy();
  });
});
