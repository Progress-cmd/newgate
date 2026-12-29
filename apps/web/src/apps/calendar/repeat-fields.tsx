import { Alert } from '@newgate/ui';
import { type RefObject, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { FREQUENCIES, WEEKDAYS } from '../../lib/api.ts';
import { firstDayOfWeek } from './dates.ts';
import { weekdayName } from './labels.ts';
import { ENDS, type RepeatChoice, type RepeatProblem, weekdayOf } from './repeat.ts';

/** Répétition d'un événement : son rythme, ses jours et sa fin. */
export function RepeatFields({
  value,
  start,
  problem,
  problemField,
  className: input,
  onChange,
}: {
  value: RepeatChoice;
  /** Jour du début, `AAAA-MM-JJ`. */
  start: string;
  problem: RepeatProblem | null;
  /** Contient le champ à corriger. */
  problemField: RefObject<HTMLDivElement | null>;
  /** Aspect des champs du formulaire. */
  className: string;
  onChange: (patch: Partial<RepeatChoice>) => void;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const locale = i18n.language;
  const { frequency, ends } = value;
  const from = firstDayOfWeek(locale) - 1;
  const days = [...WEEKDAYS.slice(from), ...WEEKDAYS.slice(0, from)];
  const first = weekdayOf(start);
  const invalid = (...problems: RepeatProblem[]) =>
    problem !== null && problems.includes(problem)
      ? { 'aria-invalid': true, 'aria-describedby': `${id}-error` }
      : {};
  const error = (...problems: RepeatProblem[]) =>
    problem !== null &&
    problems.includes(problem) && (
      <div id={`${id}-error`}>
        <Alert tone="error">{t(`calendar.form.${problem}`)}</Alert>
      </div>
    );

  return (
    <div ref={problemField} className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={`${id}-frequency`} className="font-medium">
            {t('calendar.form.repeat')}
          </label>
          <select
            id={`${id}-frequency`}
            value={frequency}
            className={input}
            onChange={(e) => {
              onChange({ frequency: e.target.value as RepeatChoice['frequency'] });
            }}
          >
            {(['never', ...FREQUENCIES] as const).map((one) => (
              <option key={one} value={one}>
                {t(`calendar.form.unit.${one}`)}
              </option>
            ))}
          </select>
        </div>
        {frequency !== 'never' && (
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-interval`} className="font-medium">
              {t(`calendar.form.interval.${frequency}`)}
            </label>
            <input
              id={`${id}-interval`}
              type="number"
              inputMode="numeric"
              min={1}
              max={99}
              value={value.interval}
              className={`${input} w-24`}
              {...invalid('intervalInvalid')}
              onChange={(e) => {
                onChange({ interval: e.target.value });
              }}
            />
          </div>
        )}
      </div>
      {error('intervalInvalid')}
      {frequency === 'weekly' && (
        <fieldset aria-describedby={`${id}-days`} className="flex min-w-0 flex-col gap-1">
          <legend className="mb-1 font-medium">{t('calendar.form.weekdays')}</legend>
          <div className="flex flex-wrap gap-x-4">
            {days.map((day) => (
              <label key={day} className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-5"
                  checked={day === first || value.others.includes(day)}
                  disabled={day === first}
                  onChange={(e) => {
                    const rest = value.others.filter((one) => one !== day);
                    onChange({ others: e.target.checked ? [...rest, day] : rest });
                  }}
                />
                {weekdayName(day, locale)}
              </label>
            ))}
          </div>
          <p id={`${id}-days`} className="text-sm text-muted">
            {t('calendar.form.weekdaysHelp')}
          </p>
        </fieldset>
      )}
      {frequency === 'monthly' && Number(start.slice(8, 10)) > 28 && (
        <p className="text-sm text-muted">{t('calendar.form.shortMonths')}</p>
      )}
      {frequency !== 'never' && (
        <div className="flex flex-wrap gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${id}-ends`} className="font-medium">
              {t('calendar.form.ends')}
            </label>
            <select
              id={`${id}-ends`}
              value={ends}
              className={input}
              onChange={(e) => {
                onChange({ ends: e.target.value as RepeatChoice['ends'] });
              }}
            >
              {ENDS.map((one) => (
                <option key={one} value={one}>
                  {t(`calendar.form.endsOn.${one}`)}
                </option>
              ))}
            </select>
          </div>
          {ends === 'until' && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${id}-until`} className="font-medium">
                {t('calendar.form.until')}
              </label>
              <input
                id={`${id}-until`}
                type="date"
                min={start}
                value={value.until}
                className={input}
                {...invalid('untilInvalid', 'untilBeforeStart')}
                onChange={(e) => {
                  onChange({ until: e.target.value });
                }}
              />
            </div>
          )}
          {ends === 'count' && (
            <div className="flex min-w-0 flex-col gap-1">
              <label htmlFor={`${id}-count`} className="font-medium">
                {t('calendar.form.count')}
              </label>
              <input
                id={`${id}-count`}
                type="number"
                inputMode="numeric"
                min={1}
                max={999}
                value={value.count}
                className={`${input} w-24`}
                {...invalid('countInvalid')}
                onChange={(e) => {
                  onChange({ count: e.target.value });
                }}
              />
            </div>
          )}
        </div>
      )}
      {error('untilInvalid', 'untilBeforeStart', 'countInvalid')}
    </div>
  );
}
