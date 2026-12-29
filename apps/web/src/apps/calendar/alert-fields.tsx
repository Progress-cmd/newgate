import { Button, Icon } from '@newgate/ui';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAlertText } from './labels.ts';

/** Minutes avant le début ; pour une journée entière, 9 h du matin ce jour-là ou un jour d'avant. */
const TIMED = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10_080];
const WHOLE_DAY = [-540, 900, 2340, 9540];
/** Rappels ajoutés ici au plus. */
const MAX = 5;

/** Le rappel le plus proche quand l'événement devient, ou cesse d'être, une journée entière. */
export function convertAlerts(alerts: readonly number[], allDay: boolean): number[] {
  const convert = (minutes: number) => {
    if (allDay)
      return WHOLE_DAY[minutes < 1440 ? 0 : minutes < 2880 ? 1 : minutes < 10_080 ? 2 : 3];
    return minutes <= 0 ? 10 : Math.max(1, Math.round(minutes / 1440)) * 1440;
  };
  return [...new Set(alerts.map(convert))].filter((m) => m !== undefined);
}

/** Rappels d'un événement, un par ligne ; ceux d'un autre logiciel sont dits, sans se changer. */
export function AlertFields({
  alerts,
  allDay,
  others,
  copied,
  className,
  onChange,
}: {
  alerts: readonly number[];
  allDay: boolean;
  others: number;
  /** Une copie ne reprend pas ceux d'un autre logiciel. */
  copied: boolean;
  /** Aspect des champs du formulaire. */
  className: string;
  onChange: (alerts: number[]) => void;
}) {
  const { t } = useTranslation();
  const alertText = useAlertText();
  const id = useId();
  const group = useRef<HTMLFieldSetElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const presets = allDay ? WHOLE_DAY : TIMED;
  const usual = allDay ? [900, -540, 2340, 9540] : [10, 60, 1440, ...TIMED];
  const next = usual.find((m) => !alerts.includes(m));
  // Une ligne ajoutée prend le focus ; retirée, elle le rend à sa voisine (WCAG 2.4.3).
  const focus = useRef<number | null>(null);
  useEffect(() => {
    if (focus.current === null) return;
    const selects = group.current?.querySelectorAll('select') ?? [];
    (selects[Math.min(focus.current, selects.length - 1)] ?? addButton.current)?.focus();
    focus.current = null;
  }, [alerts]);

  return (
    <fieldset ref={group} className="flex min-w-0 flex-col gap-2">
      <legend className="mb-1 font-medium">{t('calendar.form.alerts')}</legend>
      {alerts.map((minutes, index) => {
        const options = presets.includes(minutes) ? presets : [minutes, ...presets];
        return (
          // Les lignes n'ont pas d'autre identité que leur rang.
          <div key={index} className="flex items-center gap-2">
            <label htmlFor={`${id}-${String(index)}`} className="sr-only">
              {t('calendar.form.alert', { n: index + 1 })}
            </label>
            <select
              id={`${id}-${String(index)}`}
              value={minutes}
              className={`${className} min-w-0 flex-1`}
              onChange={(e) => {
                onChange(alerts.map((one, i) => (i === index ? Number(e.target.value) : one)));
              }}
            >
              {options.map((option) => (
                <option key={option} value={option}>
                  {alertText(option, allDay)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={t('calendar.form.removeAlert', { n: index + 1 })}
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-surface"
              onClick={() => {
                focus.current = index;
                onChange(alerts.filter((_, i) => i !== index));
              }}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        );
      })}
      {others > 0 && (
        <p className="text-sm text-muted">
          {t(copied ? 'calendar.alert.notCopied' : 'calendar.alert.others', { count: others })}
        </p>
      )}
      {alerts.length < MAX && next !== undefined && (
        <Button
          ref={addButton}
          variant="secondary"
          className="self-start"
          onClick={() => {
            focus.current = alerts.length;
            onChange([...alerts, next]);
          }}
        >
          <Icon name="plus" />
          {t('calendar.form.addAlert')}
        </Button>
      )}
      <p className="text-sm text-muted">{t('calendar.form.alertsHelp')}</p>
    </fieldset>
  );
}
