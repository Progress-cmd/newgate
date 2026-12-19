// Tailles, dates et pourcentages au format de la langue de l'interface (base 1000, quota compris).

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte', 'petabyte'] as const;

export function formatBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: UNITS[unit],
    unitDisplay: 'short',
    maximumFractionDigits: unit === 0 ? 0 : 1,
  }).format(value);
}

export function formatDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

/** L'heure seule, dans le fuseau du lecteur : « 15 h 42 » en français, « 3:42 PM » en anglais. */
export function formatClock(iso: string, locale: string): string {
  const at = new Date(iso);
  if (locale.split('-')[0] !== 'fr') {
    return new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(at);
  }
  const parts = new Intl.DateTimeFormat(locale, {
    hour: 'numeric',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  // Espaces insécables : l'heure ne se coupe pas en fin de ligne.
  return `${part('hour')}\u00a0h\u00a0${part('minute')}`;
}

/** Avec les secondes, quand deux dates proches doivent se distinguer. */
export function formatPreciseDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(
    new Date(iso),
  );
}

export function formatPercent(ratio: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(
    ratio,
  );
}
