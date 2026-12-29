// Recherche d'événements (D-133). Celle de Stalwart veut des mots entiers et leurs accents (fait 62) : NewGate lit
// les événements et compare lui-même, comme pour les contacts.
import { isRecurring, type JsEvent, type Occurrence, toEventView, toOccurrence } from './event.ts';
import type { Recurrence } from './recurrence.ts';
import { addDays, utcToLocal } from './time.ts';

/** Texte comparable : minuscules, sans accents, apostrophes et ligatures comme on les tape. */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('’', "'")
    .replaceAll('œ', 'oe')
    .replaceAll('æ', 'ae');

/** Texte où l'on cherche : titre, lieux, description. */
export const searchedText = (js: JsEvent): string =>
  [
    js.title ?? '',
    ...Object.values(js.locations ?? {}).map((l) => l.name ?? ''),
    js.description ?? '',
  ].join('\n');

/** Chaque mot apparaît dans le titre, un lieu ou la description. */
export function matchesEvent(js: JsEvent, query: string): boolean {
  const text = fold(searchedText(js));
  return fold(query)
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export interface FoundEvent extends Occurrence {
  location: string | null;
  recurrence: Recurrence | null;
  /** Fini ; une série l'est quand sa dernière date est passée. */
  past: boolean;
}

/** Jours entre deux dates d'une règle, au plus ; `null` : règle trop riche pour le dire. */
function longestTurn(rule: Record<string, unknown>, start: string): number | null {
  const day = Number(start.slice(8, 10));
  const byDay = Array.isArray(rule.byDay) ? rule.byDay.length : 0;
  const { bySetPosition, byMonth, byMonthDay } = rule;
  switch (rule.frequency) {
    case 'daily':
      return byDay > 0 || byMonth != null || byMonthDay != null ? null : 1;
    case 'weekly':
      return bySetPosition != null || byMonth != null ? null : 7 / Math.max(1, byDay);
    case 'monthly':
      // Un mois qui n'a pas ce jour est sauté, jamais deux de suite.
      if (byDay > 0 || byMonth != null || byMonthDay != null) return null;
      if (day <= 28) return 31;
      return (rule.interval ?? 1) === 1 ? 62 : null;
    case 'yearly':
      if (byDay > 0 || byMonthDay != null) return null;
      // Huit ans séparent parfois deux 29 février (1896 et 1904, 2096 et 2104).
      return start.slice(5, 10) === '02-29' ? 8 * 366 : 366;
    default:
      return null;
  }
}

const latest = (dates: readonly string[]) => dates.reduce((a, b) => (a > b ? a : b), '');

/** Dernier jour possible d'une série, sans la déplier ; `null` : sans fin, ou inconnu. */
function lastDay(js: JsEvent): string | null {
  const start = (js.start ?? '1970-01-01').slice(0, 10);
  // Dates ajoutées (RDATE) ou déplacées une à une.
  const added = Object.entries(
    (js.recurrenceOverrides ?? {}) as Record<
      string,
      { excluded?: unknown; start?: unknown } | null
    >,
  )
    .filter(([, change]) => change?.excluded !== true)
    .map(([date, change]) =>
      (typeof change?.start === 'string' ? change.start : date).slice(0, 10),
    );
  if (js.recurrenceRules != null) return null;
  const rule = js.recurrenceRule as Record<string, unknown> | null | undefined;
  if (rule == null) return latest([start, ...added]);
  if (typeof rule.until === 'string') return latest([rule.until.slice(0, 10), ...added]);
  if (typeof rule.count !== 'number') return null;
  const turn = longestTurn(rule, start);
  if (turn === null) return null;
  const every = typeof rule.interval === 'number' ? rule.interval : 1;
  // Une semaine de plus : la première peut être entamée.
  const days = Math.min(Math.ceil(rule.count * turn) * every + 7, 366_000);
  return latest([addDays(start, days), ...added]);
}

/** Ce qui vient d'abord, le plus proche en tête ; puis le passé, le plus récent en tête. */
function byDate<T>(past: (one: T) => boolean, start: (one: T) => string) {
  return (a: T, b: T): number => {
    if (past(a) !== past(b)) return past(a) ? 1 : -1;
    const [x, y] = [start(a), start(b)];
    const order = x < y ? -1 : x > y ? 1 : 0;
    return past(a) ? -order : order;
  };
}

/** Les `limit` premiers résultats, aux heures de l'utilisateur. */
export function searchResults(
  events: readonly JsEvent[],
  viewerTimeZone: string,
  now: Date,
  limit: number,
): FoundEvent[] {
  const time = utcToLocal(now, viewerTimeZone);
  const today = time.slice(0, 10);
  const over = (js: JsEvent) => {
    const last = lastDay(js);
    return last !== null && last < today;
  };
  // Convertir une heure coûte cher : le choix se fait au jour près, dans le fuseau de chaque événement.
  const rough = events.map((js) => {
    const start = js.start ?? '';
    return { js, start, past: isRecurring(js) ? over(js) : start.slice(0, 10) < today };
  });
  rough.sort(
    byDate(
      (one) => one.past,
      (one) => one.start,
    ),
  );
  const compare = byDate<FoundEvent>(
    (one) => one.past,
    (one) => one.start,
  );
  return rough
    .slice(0, limit)
    .map(({ js }): FoundEvent => {
      const occurrence = toOccurrence(js, viewerTimeZone);
      const { location, recurrence } = toEventView(js);
      // Une date se compare à une heure : la journée entière finit à minuit.
      const past = occurrence.recurring ? over(js) : occurrence.end <= time;
      return { ...occurrence, location, recurrence, past };
    })
    .sort((a, b) => compare(a, b) || a.title.localeCompare(b.title));
}
