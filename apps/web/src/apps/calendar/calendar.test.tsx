import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ApiClient,
  CalendarEvent,
  CalendarInfo,
  ImportResult,
  Occurrence,
} from '../../lib/api.ts';
import { axeViolations, renderApp } from '../../test-support.tsx';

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
};

function fakeCalendar(occurrences: Occurrence[] = [DENTIST], truncated = false) {
  const events = new Map<string, CalendarEvent>([['ev1', DENTIST_EVENT]]);
  const api: Partial<ApiClient> = {
    listCalendars: vi.fn(() => Promise.resolve(CALENDARS)),
    listOccurrences: vi.fn(() => Promise.resolve({ items: occurrences, truncated })),
    getEvent: vi.fn((id: string) =>
      Promise.resolve(
        events.get(id) ?? {
          ...DENTIST_EVENT,
          id,
          title: 'Réunion hebdo',
          description: null,
          location: null,
          recurring: true,
        },
      ),
    ),
    createEvent: vi.fn(() => Promise.resolve(DENTIST_EVENT)),
    updateEvent: vi.fn(() => Promise.resolve(DENTIST_EVENT)),
    deleteEvent: vi.fn(() => Promise.resolve()),
    importCalendar: vi.fn(() =>
      Promise.resolve<ImportResult>({
        created: 2,
        skipped: 1,
        failed: [{ uid: 'big@x', reason: 'maxAttendees' }],
      }),
    ),
  };
  return api;
}

function openCalendar(path: string, occurrences?: Occurrence[], truncated?: boolean) {
  const api = fakeCalendar(occurrences, truncated);
  const view = renderApp({ path, api });
  return { api, view };
}

const period = () => screen.findByRole('heading', { level: 2 });

async function tabTo(user: UserEvent, name: string): Promise<void> {
  const target = await screen.findByRole('button', { name });
  for (let i = 0; i < 40 && document.activeElement !== target; i += 1) await user.tab();
  expect(document.activeElement).toBe(target);
}

/** Case du jour en vue mois, trouvée par le nom complet de son bouton. */
const dayCell = (name: string) => screen.getByRole('button', { name }).closest('td') as HTMLElement;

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
    await user.click(await screen.findByRole('button', { name: 'jeudi 24 décembre 2026' }));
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
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Applications' }));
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

  it('keeps a recurring series read-only, with a message', async () => {
    const user = userEvent.setup();
    openCalendar('/calendar?view=week&date=2026-12-08', [
      occurrence({
        eventId: 'ev2',
        title: 'Réunion hebdo',
        start: '2026-12-09T09:00:00',
        end: '2026-12-09T10:00:00',
        recurring: true,
      }),
    ]);
    await user.click(await screen.findByRole('button', { name: /Réunion hebdo/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Réunion hebdo' });
    expect(await within(dialog).findByText(/fait partie d'une série/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Modifier' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Supprimer' })).toBeNull();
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
