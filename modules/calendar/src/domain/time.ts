// Heures locales, fuseaux IANA et durées JSCalendar (D-65), par Intl seulement : Node n'a pas
// encore Temporal. Une heure locale s'écrit `YYYY-MM-DDTHH:mm:ss`, une date `YYYY-MM-DD`.

/** Fuseau inconnu d'Intl (donc de la base IANA embarquée par Node). */
export class InvalidTimeZoneError extends Error {
  constructor() {
    super('Fuseau horaire inconnu');
    this.name = 'InvalidTimeZoneError';
  }
}

/** Fin avant le début, ou égale. */
export class EndBeforeStartError extends Error {
  constructor() {
    super('La fin doit suivre le début');
    this.name = 'EndBeforeStartError';
  }
}

/** Heure sautée au passage à l'heure d'été : elle n'existe pas dans ce fuseau. */
export class NonexistentLocalTimeError extends Error {
  constructor() {
    super('Heure locale inexistante dans ce fuseau');
    this.name = 'NonexistentLocalTimeError';
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (found === undefined) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** Le nom de fuseau, s'il est connu ; sinon InvalidTimeZoneError. */
export function validTimeZone(timeZone: string): string {
  if (timeZone === '' || timeZone.length > 64) throw new InvalidTimeZoneError();
  try {
    formatter(timeZone);
    return timeZone;
  } catch {
    throw new InvalidTimeZoneError();
  }
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
export const LOCAL_DATE_TIME = LOCAL;
export const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Champs d'une heure locale, en millisecondes « murales » (comme si le fuseau était UTC). */
function wallMs(local: string): number {
  const m = LOCAL.exec(local);
  if (m === null) throw new RangeError('Heure locale mal formée');
  const [, y, mo, d, h, mi, s] = m.map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const ms = Date.UTC(y, mo - 1, d, h, mi, Number.isNaN(s) ? 0 : s);
  const back = new Date(ms);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59) {
    throw new RangeError('Date inexistante');
  }
  return ms;
}

function formatWall(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** Heure locale d'un instant dans un fuseau. */
export function utcToLocal(instant: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    formatter(validTimeZone(timeZone))
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year ?? ''}-${parts.month ?? ''}-${parts.day ?? ''}T${parts.hour ?? ''}:${
    parts.minute ?? ''
  }:${parts.second ?? ''}`;
}

/** Décalage du fuseau à cet instant, en millisecondes. */
function offsetAt(utcMs: number, timeZone: string): number {
  return wallMs(utcToLocal(new Date(utcMs), timeZone)) - Math.floor(utcMs / 1000) * 1000;
}

const DAY_MS = 86_400_000;

/**
 * Instant d'une heure locale dans un fuseau. Une heure sautée (passage à l'heure d'été) donne
 * NonexistentLocalTimeError ; une heure ambiguë (retour à l'heure d'hiver) prend la première.
 */
export function localToUtc(local: string, timeZone: string): Date {
  validTimeZone(timeZone);
  const wall = wallMs(local);
  // Les décalages possibles sont ceux de la veille et du lendemain : un changement d'heure par jour au plus.
  const offsets = new Set([offsetAt(wall - DAY_MS, timeZone), offsetAt(wall + DAY_MS, timeZone)]);
  const candidates = [...offsets]
    .map((offset) => wall - offset)
    .filter((utc) => wallMs(utcToLocal(new Date(utc), timeZone)) === wall)
    .sort((a, b) => a - b);
  const first = candidates[0];
  if (first === undefined) throw new NonexistentLocalTimeError();
  return new Date(first);
}

/** Date décalée de `days` jours. */
export function addDays(date: string, days: number): string {
  if (!LOCAL_DATE.test(date)) throw new RangeError('Date mal formée');
  return formatWall(wallMs(`${date}T00:00:00`) + days * DAY_MS).slice(0, 10);
}

/** Nombre de jours de `from` à `to`. */
export function daysBetween(from: string, to: string): number {
  return Math.round((wallMs(`${to}T00:00:00`) - wallMs(`${from}T00:00:00`)) / DAY_MS);
}

/** Durée JSCalendar : jours nominaux et temps exact (RFC 8984, §1.4.6). */
export interface Duration {
  days: number;
  ms: number;
}

/** Heure murale décalée d'une durée (pour les heures flottantes et les journées entières). */
export function shiftLocal(local: string, duration: Duration): string {
  return formatWall(wallMs(local) + duration.days * DAY_MS + duration.ms);
}

const DURATION = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

/** Durée JSCalendar positive (`P1D`, `PT1H30M`, `P2W`…). */
export function parseDuration(text: string): Duration {
  const m = DURATION.exec(text);
  if (m === null || text === 'P' || text.endsWith('T')) throw new RangeError('Durée mal formée');
  const n = (i: number) => Number(m[i] ?? 0);
  return { days: n(1) * 7 + n(2), ms: ((n(3) * 60 + n(4)) * 60 + n(5)) * 1000 };
}

export function formatDuration({ days, ms }: Duration): string {
  const seconds = Math.round(ms / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const time = `${h > 0 ? `${String(h)}H` : ''}${m > 0 ? `${String(m)}M` : ''}${
    s > 0 ? `${String(s)}S` : ''
  }`;
  if (days === 0 && time === '') return 'PT0S';
  return `P${days > 0 ? `${String(days)}D` : ''}${time === '' ? '' : `T${time}`}`;
}

/** Clé de chemin JMAP (JSON Pointer, RFC 6901). */
export const pointer = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');
