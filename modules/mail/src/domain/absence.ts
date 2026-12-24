// Réponse d'absence (D-109) : des jours entiers dans le fuseau de la personne, des instants dans Stalwart.
import { z } from 'zod';

/** Stalwart refuse à partir de 2 048 octets (fait 56). */
export const ABSENCE_TEXT_BYTES = 2000;
export const ABSENCE_SUBJECT_LENGTH = 100;

const HOUR_MS = 3_600_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** Date locale `AAAA-MM-JJ` d'un instant ; RangeError si le fuseau est inconnu. */
function localDay(instant: number, timeZone: string): string {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat('en', {
      timeZone,
      calendar: 'iso8601',
      numberingSystem: 'latn',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  const parts = new Map(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
  return [parts.get('year'), parts.get('month'), parts.get('day')].join('-');
}

function knownTimeZone(timeZone: string): boolean {
  try {
    localDay(0, timeZone);
    return true;
  } catch {
    return false;
  }
}

/** Première seconde du jour : minuit, ou plus tard si un changement d'heure saute minuit. */
export function startOfDay(day: string, timeZone: string): Date {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  // Les décalages vont de -12 h à +14 h : le jour commence entre ces deux bornes, en secondes.
  let before = (midnight - 15 * HOUR_MS) / 1000;
  let after = (midnight + 13 * HOUR_MS) / 1000;
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (localDay(middle * 1000, timeZone) < day) before = middle;
    else after = middle;
  }
  return new Date(after * 1000);
}

const nextDay = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 24 * HOUR_MS).toISOString().slice(0, 10);

const timeZoneName = z.string().max(64).refine(knownTimeZone);
/** Une année mal tapée donnerait une borne que Stalwart ignore sans le dire. */
const plausibleDay = z.iso.date().refine((day) => day >= '2000-01-01' && day < '2100-01-01');

export const absenceRequest = z
  .object({
    firstDay: plausibleDay,
    /** Compris ; null : jusqu'à ce que la personne l'arrête. */
    lastDay: plausibleDay.nullable(),
    timeZone: timeZoneName,
    subject: z
      .string()
      .max(ABSENCE_SUBJECT_LENGTH * 2)
      .transform((subject) => subject.replace(/[\p{Cc}\s]+/gu, ' ').trim())
      .refine((subject) => subject !== '' && subject.length <= ABSENCE_SUBJECT_LENGTH),
    text: z
      .string()
      .max(ABSENCE_TEXT_BYTES * 2)
      .transform((text) => text.replace(/\r\n?/g, '\n').trim())
      .refine((text) => text !== '' && Buffer.byteLength(text) <= ABSENCE_TEXT_BYTES),
  })
  .strict()
  .refine(({ firstDay, lastDay }) => lastDay === null || lastDay >= firstDay);
export type AbsenceRequest = z.infer<typeof absenceRequest>;

/** Les deux bornes sont comprises, comme dans la règle de Stalwart. */
export function windowOf({
  firstDay,
  lastDay,
  timeZone,
}: Pick<AbsenceRequest, 'firstDay' | 'lastDay' | 'timeZone'>): { from: Date; to: Date | null } {
  return {
    from: startOfDay(firstDay, timeZone),
    to: lastDay === null ? null : new Date(startOfDay(nextDay(lastDay), timeZone).getTime() - 1000),
  };
}

export const storedAbsence = z.object({
  isEnabled: z.boolean(),
  fromDate: z.string().nullish(),
  toDate: z.string().nullish(),
  subject: z.string().nullish(),
  textBody: z.string().nullish(),
});
export type StoredAbsence = z.infer<typeof storedAbsence>;

export const absenceSchema = z.object({
  /** `planned` : le premier jour n'est pas venu ; `off` : arrêtée, terminée ou jamais écrite. */
  state: z.enum(['off', 'planned', 'active']),
  firstDay: z.string().nullable(),
  lastDay: z.string().nullable(),
  subject: z.string(),
  text: z.string(),
  /** Fuseau où les jours ont été choisis ; null : jamais écrite. */
  timeZone: z.string().nullable(),
});
export type Absence = z.infer<typeof absenceSchema>;

export function absenceView(stored: StoredAbsence, timeZone: string | null, now: Date): Absence {
  const [from, to] = [stored.fromDate, stored.toDate].map((date) =>
    date == null ? null : Date.parse(date),
  );
  const day = (instant: number | null | undefined) =>
    instant == null ? null : localDay(instant, timeZone ?? 'UTC');
  const over = to != null && now.getTime() >= to + 1000;
  const early = from != null && now.getTime() < from;
  return {
    state: !stored.isEnabled || over ? 'off' : early ? 'planned' : 'active',
    firstDay: day(from),
    lastDay: day(to),
    subject: stored.subject ?? '',
    text: stored.textBody ?? '',
    timeZone,
  };
}
