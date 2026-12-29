// API publique du module calendar (couche 5) : événements, fuseaux et occurrences sur Stalwart, par
// le module mail (D-57, D-58, D-65). Aucune table en 2.1.
export {
  type CalendarApi,
  CALENDAR_MODULE,
  type CalendarInput,
  type CalendarView,
  createCalendarModule,
  InvalidWindowError,
  MAX_CALENDARS,
  MAX_FOUND,
  MAX_OCCURRENCES,
  MAX_WINDOW_DAYS,
  type OccurrenceQuery,
  TooManyCalendarsError,
} from './application/calendar.ts';
export {
  eventChanges,
  type EventChanges,
  eventInput,
  type EventInput,
  type EventView,
  type Occurrence,
  ChangedDatesError,
  ReadOnlyRecurrenceError,
} from './domain/event.ts';
export { type Recurrence, type Weekday } from './domain/recurrence.ts';
export { type FoundEvent } from './domain/search.ts';
export {
  EndBeforeStartError,
  InvalidTimeZoneError,
  NonexistentLocalTimeError,
} from './domain/time.ts';
export {
  CALENDAR_EXPORTS_PER_HOUR,
  CALENDAR_IMPORTS_PER_HOUR,
  CALENDAR_WRITES_PER_MINUTE,
  registerCalendarRoutes,
} from './http/routes.ts';
export {
  type CalendarImporter,
  createCalendarImporter,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_EVENTS,
  type ImportResult,
  ImportTooLargeError,
  MalformedImportError,
} from './application/import.ts';
export {
  type CalendarInvitations,
  INVITATION_MAX_BYTES,
  InvitationNotApplicableError,
  type InvitationView,
} from './application/invitations.ts';
export { type InvitationAnswer } from './domain/invitation.ts';
