// Page de l'appli Agenda, chargée à la demande par le routeur (avec Temporal ou son polyfill).
import { RequireSession } from '../../shell/require-session.tsx';
import { CalendarView } from './calendar-view.tsx';

export function CalendarPage() {
  return <RequireSession>{(user) => <CalendarView user={user} />}</RequireSession>;
}
