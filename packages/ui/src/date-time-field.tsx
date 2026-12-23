import { useId } from 'react';

export interface DateTimeFieldProps {
  /** Nom du groupe (« Début », « Fin »). */
  legend: string;
  dateLabel: string;
  timeLabel: string;
  /** `AAAA-MM-JJ`. */
  date: string;
  /** `HH:MM` ; absent pour une journée entière (pas de champ d'heure). */
  time?: string | undefined;
  onDateChange: (date: string) => void;
  onTimeChange: (time: string) => void;
  invalid?: boolean;
  /** Identifiant du message d'erreur ou d'aide. */
  describedBy?: string | undefined;
}

/**
 * Date et heure natives du navigateur : clavier, lecteurs d'écran et format de la langue fournis
 * par le système (24 h en français), sans script tiers.
 */
export function DateTimeField(props: DateTimeFieldProps) {
  const dateId = useId();
  const timeId = useId();
  const aria = {
    'aria-invalid': props.invalid === true ? true : undefined,
    'aria-describedby': props.describedBy,
  };
  const input = 'rounded-md border border-border bg-bg px-3 py-2 text-text';
  return (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="font-medium max-sm:mb-1">{props.legend}</legend>
      <div className="flex flex-wrap gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={dateId} className="text-sm text-muted">
            {props.dateLabel}
          </label>
          <input
            id={dateId}
            type="date"
            required
            value={props.date}
            className={input}
            {...aria}
            onChange={(e) => {
              props.onDateChange(e.target.value);
            }}
          />
        </div>
        {props.time !== undefined && (
          <div className="flex flex-col gap-1">
            <label htmlFor={timeId} className="text-sm text-muted">
              {props.timeLabel}
            </label>
            <input
              id={timeId}
              type="time"
              required
              step={60}
              value={props.time}
              className={input}
              {...aria}
              onChange={(e) => {
                props.onTimeChange(e.target.value);
              }}
            />
          </div>
        )}
      </div>
    </fieldset>
  );
}
