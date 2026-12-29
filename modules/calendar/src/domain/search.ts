// Recherche d'événements (D-133). Celle de Stalwart veut des mots entiers et leurs accents (fait 62) : NewGate lit
// les événements et compare lui-même, comme pour les contacts.
import { isRecurring, type JsEvent, type Occurrence, toEventView, toOccurrence } from './event.ts';
import type { Recurrence } from './recurrence.ts';
import { addDays, utcToLocal } from './time.ts';

/** Texte comparable : minuscules, sans accents. */
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Chaque mot apparaît dans le titre, un lieu ou la description. */
export function matchesEvent(js: JsEvent, query: string): boolean {
  const places = Object.values(js.locations ?? {}).map((l) => l.name ?? '');
  const text = fold([js.title ?? '', ...places, js.description ?? ''].join('\n'));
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

/** Durée d'un tour au plus, en jours. */
const TURN: Record<string, number> = { daily: 1, weekly: 7, monthly: 31, yearly: 366 };

/** Dernier jour possible d'une série, sans la déplier ; `null` : sans fin, ou règle inconnue. */
function lastDay(js: JsEvent): string | null {
  const rule = js.recurrenceRule as Record<string, unknown> | null | undefined;
  if (typeof rule?.until === 'string') return rule.until.slice(0, 10);
  const turn = TURN[String(rule?.frequency)];
  if (typeof rule?.count !== 'number' || turn === undefined) return null;
  const every = typeof rule.interval === 'number' ? rule.interval : 1;
  const each = Array.isArray(rule.byDay) ? Math.max(1, rule.byDay.length) : 1;
  const days = Math.min(Math.ceil(rule.count / each) * every * turn, 366_000);
  return addDays((js.start ?? '1970-01-01').slice(0, 10), days);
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
