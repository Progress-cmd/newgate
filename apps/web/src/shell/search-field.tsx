import { Icon } from '@newgate/ui';
import { useId } from 'react';

/** Champ de recherche de la barre du haut : ce qu'il cherche est dit par son libellé, repris en indication. */
export function SearchField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div role="search" className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Icon name="search" size={18} className="absolute start-3 top-3 text-muted" />
      <input
        id={id}
        type="search"
        value={value}
        placeholder={label}
        autoComplete="off"
        className="h-10 w-full rounded-md border border-border bg-bg ps-10 pe-3 text-md text-text placeholder:text-muted"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </div>
  );
}
