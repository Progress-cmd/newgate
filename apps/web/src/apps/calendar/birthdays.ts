// Anniversaires des contacts (D-136), montrés comme un agenda de plus : lus dans le carnet, jamais écrits.
import type { ContactBirthday, Occurrence } from '../../lib/api.ts';
import type { Range } from './dates.ts';
import { type PlainDate, Temporal } from './temporal.ts';

/** Un identifiant d'agenda n'a jamais de deux-points (RFC 8620). */
export const BIRTHDAYS = ':birthdays';
/** Rose de la palette des agendas. */
export const BIRTHDAYS_COLOR = '#b0307a';

export interface BirthdayDate {
  contact: ContactBirthday;
  date: PlainDate;
  /** Années révolues ; nul le jour de la naissance, ou si l'année n'est pas connue. */
  age: number | null;
}

/** Un par an ; né un 29 février, le 28 les autres années. */
export function birthdaysIn(contacts: readonly ContactBirthday[], range: Range): BirthdayDate[] {
  const last = range.to.subtract({ days: 1 }).year;
  const found: BirthdayDate[] = [];
  for (const contact of contacts) {
    const [, born, month, day] = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(contact.birthday) ?? [];
    if (born === undefined) continue;
    for (let { year } = range.from; year <= last; year += 1) {
      const date = Temporal.PlainDate.from(
        { year, month: Number(month), day: Number(day) },
        { overflow: 'constrain' },
      );
      const age = born === '-' ? null : year - Number(born);
      const shown =
        Temporal.PlainDate.compare(date, range.from) >= 0 &&
        Temporal.PlainDate.compare(date, range.to) < 0;
      if (shown && (age === null || age >= 0)) {
        found.push({ contact, date, age: age === 0 ? null : age });
      }
    }
  }
  return found;
}

export const birthdayOccurrence = ({ contact, date }: BirthdayDate, title: string): Occurrence => ({
  eventId: contact.contactId,
  occurrenceId: `${BIRTHDAYS}:${contact.contactId}:${date.toString()}`,
  calendarId: BIRTHDAYS,
  title,
  start: date.toString(),
  end: date.add({ days: 1 }).toString(),
  allDay: true,
  timeZone: null,
  recurring: true,
});
