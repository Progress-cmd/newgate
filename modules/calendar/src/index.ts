// API publique du module calendar (couche 5) : événements, fuseaux et occurrences sur Stalwart, par
// le module mail (D-57, D-58, D-65). Aucune table en 2.1.
export {
  type CalendarApi,
  CALENDAR_MODULE,
  type CalendarView,
  createCalendarModule,
  InvalidWindowError,
  MAX_OCCURRENCES,
  MAX_WINDOW_DAYS,
  type OccurrenceQuery,
} from './application/calendar.ts';
export {
  EndBeforeStartError,
  eventChanges,
  type EventChanges,
  eventInput,
  type EventInput,
  type EventView,
  type Occurrence,
  ReadOnlyRecurrenceError,
} from './domain/event.ts';
export { InvalidTimeZoneError, NonexistentLocalTimeError } from './domain/time.ts';
export { CALENDAR_WRITES_PER_MINUTE, registerCalendarRoutes } from './http/routes.ts';
