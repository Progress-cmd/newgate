// Paramètres d'URL de l'agenda (/calendar?view=week&date=2026-12-08), lus par le routeur.
export const CALENDAR_VIEWS = ['month', 'week', 'day', 'list'] as const;
export type CalendarViewName = (typeof CALENDAR_VIEWS)[number];

export interface CalendarSearch {
  view?: CalendarViewName;
  /** Jour affiché, `AAAA-MM-JJ`. */
  date?: string;
}

/** Garde ce qui est valide, ignore le reste : une URL abîmée ouvre l'agenda d'aujourd'hui. */
export function calendarSearch(raw: Record<string, unknown>): CalendarSearch {
  const search: CalendarSearch = {};
  const { view, date } = raw;
  if (typeof view === 'string' && (CALENDAR_VIEWS as readonly string[]).includes(view)) {
    search.view = view as CalendarViewName;
  }
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) search.date = date;
  return search;
}
