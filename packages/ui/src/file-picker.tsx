import { type Ref, useId, useState } from 'react';
import { buttonClasses } from './button.tsx';
import { cx } from './class-names.ts';

export interface FilePickerProps {
  /** Nom du champ, affiché au-dessus. */
  label: string;
  /** Texte du bouton. */
  choose: string;
  /** Dit qu'aucun fichier n'est choisi. */
  none: string;
  /** Aide, sous le bouton. */
  help?: string;
  accept?: string;
  disabled?: boolean;
  invalid?: boolean;
  ref?: Ref<HTMLInputElement>;
  onPick: (file: File | null) => void;
}

/**
 * Choix d'un fichier. Le champ du navigateur parle sa propre langue et n'a pas l'air d'un bouton : il reste
 * là pour le clavier et les lecteurs d'écran, qui en lisent déjà le fichier choisi, sous un bouton à nous.
 */
export function FilePicker({
  label,
  choose,
  none,
  help,
  accept,
  disabled = false,
  invalid = false,
  ref,
  onPick,
}: FilePickerProps) {
  const id = useId();
  const labelId = useId();
  const helpId = useId();
  const [name, setName] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <label id={labelId} htmlFor={id} className="font-medium">
        {label}
      </label>
      <div className="relative flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          ref={ref}
          id={id}
          type="file"
          accept={accept}
          disabled={disabled}
          aria-labelledby={labelId}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={help === undefined ? undefined : helpId}
          className="peer sr-only"
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            setName(file?.name ?? null);
            onPick(file);
          }}
        />
        <label
          htmlFor={id}
          className={buttonClasses(
            'secondary',
            cx(
              'cursor-pointer peer-disabled:cursor-not-allowed peer-disabled:opacity-60',
              'peer-focus-visible:outline-3 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
              invalid && 'border-danger-text',
            ),
          )}
        >
          {choose}
        </label>
        <span aria-hidden="true" className="min-w-0 text-sm text-muted [overflow-wrap:anywhere]">
          {name === null ? none : <bdi>{name}</bdi>}
        </span>
      </div>
      {help !== undefined && (
        <p id={helpId} className="text-sm text-muted">
          {help}
        </p>
      )}
    </div>
  );
}
