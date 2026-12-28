// Filtres d'une recherche (D-130), communs aux applis : les périodes, et l'aspect des champs.
import type { TFunction } from 'i18next';
import { z } from '../lib/zod.ts';

export const FILTER_FIELD =
  'min-h-11 w-full rounded-md border border-border bg-bg px-3 py-2 text-text';

const PERIODS = ['week', 'month', 'year'] as const;
const day = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);
/** `from` et `to` : jours de l'appareil, `AAAA-MM-JJ`, compris ; vide : sans limite de ce côté. */
export const periodSchema = z.union([z.enum(PERIODS), z.object({ from: day, to: day })]);
export type Period = z.infer<typeof periodSchema>;

const localDay = (value: string, add = 0) => {
  const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
  return new Date(y, m - 1, d + add).toISOString();
};

/** Bornes d'une période, en jours entiers de l'appareil : la même demande du matin au soir. */
export function periodBounds(
  when: Period | undefined,
  now: Date,
): { since?: string; before?: string } {
  if (when === undefined) return {};
  if (typeof when === 'object') {
    return {
      ...(when.from === '' ? {} : { since: localDay(when.from) }),
      ...(when.to === '' ? {} : { before: localDay(when.to, 1) }),
    };
  }
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const start = {
    week: () => new Date(y, m, d - 6),
    month: () => new Date(y, m, d - 29),
    year: () => new Date(y, 0, 1),
  }[when]();
  return { since: start.toISOString() };
}

export function periodLabel(t: TFunction, language: string, when: Period): string {
  if (typeof when !== 'object') return t(`common.filters.${when}`);
  const format = new Intl.DateTimeFormat(language, { dateStyle: 'long' });
  const said = (value: string) => (value === '' ? '' : format.format(new Date(localDay(value))));
  const [from, to] = [said(when.from), said(when.to)];
  return t(`common.filters.${from === '' ? 'until' : to === '' ? 'since' : 'between'}`, {
    from,
    to,
  });
}

// --- Le choix d'une période, tel que le formulaire le tient

export const WHENS = ['', ...PERIODS, 'dates'] as const;
export interface PeriodChoice {
  when: (typeof WHENS)[number];
  dates: { from: string; to: string };
}
export type PeriodProblem = 'noDate' | 'wrongDate' | 'badDates';

export const choiceOf = (when: Period | undefined): PeriodChoice =>
  typeof when === 'object'
    ? { when: 'dates', dates: when }
    : { when: when ?? '', dates: { from: '', to: '' } };

/** La période choisie, ou ce qui ne va pas et le champ à corriger. */
export function readPeriod(
  form: HTMLFormElement,
  { when, dates }: PeriodChoice,
): { when?: Period } | { problem: PeriodProblem; field: HTMLElement | undefined } {
  if (when === '') return {};
  if (when !== 'dates') return { when };
  const fields = [...form.querySelectorAll<HTMLInputElement>('input[type="date"]')];
  // Une date à moitié tapée vaut un champ vide pour la page : seul le navigateur le sait.
  const wrong = fields.find(({ validity }) => {
    const { badInput, rangeUnderflow, rangeOverflow } = validity;
    return badInput || rangeUnderflow || rangeOverflow;
  });
  if (wrong !== undefined) return { problem: 'wrongDate', field: wrong };
  const { from, to } = dates;
  if (from === '' && to === '') return { problem: 'noDate', field: fields[0] };
  if (from !== '' && to !== '' && to < from) return { problem: 'badDates', field: fields[0] };
  return { when: dates };
}
