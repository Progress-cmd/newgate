// Rappels d'un événement, en minutes avant le début (D-133). NewGate les écrit, le téléphone ou Thunderbird les
// sonne ; ceux qu'il ne sait pas écrire (heure fixe, avant la fin, courriel) sont comptés et jamais touchés.
import { z } from 'zod';
import { formatDuration, parseDuration, pointer } from './time.ts';

const DAY = 1440;
/** Un an avant, une semaine après : au-delà, le rappel reste celui d'un autre logiciel. */
const BEFORE_MAX = 365 * DAY;
const AFTER_MAX = 7 * DAY;

/** Minutes avant le début ; négatives : après (« le jour même à 9 h » d'une journée entière). */
export const alertInput = z.array(z.int().min(-AFTER_MAX).max(BEFORE_MAX)).max(20);

interface JsAlert {
  action?: unknown;
  trigger?: { offset?: unknown; relativeTo?: unknown; when?: unknown } | null;
}
type WithAlerts = { alerts?: unknown };

const entries = (js: WithAlerts) =>
  Object.entries((js.alerts ?? {}) as Record<string, JsAlert | null>);

function minutesOf(alert: JsAlert | null): number | null {
  const { offset, relativeTo } = alert?.trigger ?? {};
  if ((alert?.action ?? 'display') !== 'display' || (relativeTo ?? 'start') !== 'start')
    return null;
  const match = typeof offset === 'string' ? /^([+-]?)(P.+)$/.exec(offset) : null;
  if (match === null) return null;
  try {
    const { days, ms } = parseDuration(match[2] ?? '');
    const minutes = days * DAY + ms / 60_000;
    // `|| 0` : pas de zéro négatif.
    const before = (match[1] === '-' ? minutes : -minutes) || 0;
    return Number.isInteger(before) && before <= BEFORE_MAX && before >= -AFTER_MAX ? before : null;
  } catch {
    return null;
  }
}

/** Apple pose une alerte de 1976 pour dire « aucun rappel d'office ». */
const isMark = (alert: JsAlert | null) => {
  const when = alert?.trigger?.when;
  return typeof when === 'string' && when < '1980';
};

export interface AlertsView {
  /** Minutes avant le début, la plus proche de l'événement d'abord. */
  alerts: number[];
  /** Rappels posés par un autre logiciel, que NewGate ne sait pas écrire. */
  otherAlerts: number;
}

export function alertsOf(js: WithAlerts): AlertsView {
  const read = entries(js).filter(([, alert]) => !isMark(alert));
  const known = read.map(([, alert]) => minutesOf(alert)).filter((m) => m !== null);
  return {
    alerts: [...new Set(known)].sort((a, b) => a - b),
    otherAlerts: read.length - known.length,
  };
}

function toJs(minutes: number): Record<string, unknown> {
  const size = Math.abs(minutes);
  const duration = formatDuration({ days: Math.floor(size / DAY), ms: (size % DAY) * 60_000 });
  return {
    '@type': 'Alert',
    action: 'display',
    trigger: { '@type': 'OffsetTrigger', offset: `${minutes > 0 ? '-' : ''}${duration}` },
  };
}

/** Clés `n1`, `n2`… en évitant celles qui sont prises. */
function keyed(minutes: readonly number[], taken: ReadonlySet<string>) {
  let n = 0;
  return [...new Set(minutes)].map((one): [string, Record<string, unknown>] => {
    do n += 1;
    while (taken.has(`n${String(n)}`));
    return [`n${String(n)}`, toJs(one)];
  });
}

export const alertsToJs = (minutes: readonly number[]): Record<string, unknown> =>
  Object.fromEntries(keyed(minutes, new Set()));

/** Correctif JMAP : retire les rappels qui ne sont plus voulus, ajoute les nouveaux, laisse les autres (D-58). */
export function alertsPatch(js: WithAlerts, wanted: readonly number[]): Record<string, unknown> {
  const now = entries(js).map(([key, alert]) => ({ key, minutes: minutesOf(alert) }));
  const added = wanted.filter((one) => !now.some(({ minutes }) => minutes === one));
  if (now.length === 0) return added.length === 0 ? {} : { alerts: alertsToJs(added) };
  const gone = now.filter(({ minutes }) => minutes !== null && !wanted.includes(minutes));
  return Object.fromEntries([
    ...gone.map(({ key }) => [`alerts/${pointer(key)}`, null] as const),
    ...keyed(added, new Set(now.map(({ key }) => key))).map(
      ([key, alert]) => [`alerts/${key}`, alert] as const,
    ),
  ]);
}
