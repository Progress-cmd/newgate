// Anniversaire : `1985-04-12`, ou `--04-12` sans l'année, comme dans l'API.

export interface BirthdayFields {
  day: string;
  /** `''` ou `01` à `12`. */
  month: string;
  year: string;
}

export function birthdayFields(value: string | undefined): BirthdayFields {
  const match = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (match === null) return { day: '', month: '', year: '' };
  return {
    day: String(Number(match[3])),
    month: match[2] ?? '',
    year: match[1] === '-' ? '' : (match[1] ?? ''),
  };
}

/** `null` : aucun anniversaire ; `undefined` : la date n'existe pas ou n'est pas complète. */
export function birthdayValue(fields: BirthdayFields): string | null | undefined {
  const day = fields.day.trim();
  const year = fields.year.trim();
  if (day === '' && fields.month === '' && year === '') return null;
  if (!/^\d{1,2}$/.test(day) || fields.month === '' || !/^(\d{4})?$/.test(year)) return undefined;
  const date = `${year === '' ? '2000' : year}-${fields.month}-${day.padStart(2, '0')}`;
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number(year || '1') === 0 || Number.isNaN(parsed.getTime())) return undefined;
  // Le 30 février devient le 1er mars : la date relue doit être la même.
  if (parsed.toISOString().slice(0, 10) !== date) return undefined;
  return year === '' ? `--${date.slice(5)}` : date;
}

export function formatBirthday(value: string, language: string): string {
  const { year } = birthdayFields(value);
  const date = new Date(
    `${year === '' ? '2000' : year}${value.slice(year === '' ? 1 : 4)}T00:00:00Z`,
  );
  return new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'long',
    ...(year === '' ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(date);
}

/** Mois dans la langue de la personne, pour une liste de choix. */
export function monthNames(language: string): { value: string; label: string }[] {
  const format = new Intl.DateTimeFormat(language, { month: 'long', timeZone: 'UTC' });
  return Array.from({ length: 12 }, (_, i) => ({
    value: String(i + 1).padStart(2, '0'),
    label: format.format(new Date(Date.UTC(2000, i, 1))),
  }));
}
