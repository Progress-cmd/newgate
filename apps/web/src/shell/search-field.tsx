import { Icon } from '@newgate/ui';
import { useEffect, useEffectEvent, useId, useRef } from 'react';
import { isTyping } from '../lib/is-typing.ts';
import { usePreference } from '../lib/use-preference.ts';

/**
 * Champ de recherche de la barre du haut : ce qu'il cherche est dit par son libellé, repris en indication.
 * « / » y place le focus, sauf si l'utilisateur a coupé les raccourcis d'une touche (WCAG 2.1.4).
 */
export function SearchField({
  label,
  value,
  onChange,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [shortcuts] = usePreference('shortcuts');
  const enabled = shortcuts === 'on';
  const focusOn = useEffectEvent((event: KeyboardEvent) => {
    if (!enabled || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
    if (isTyping(event)) return;
    event.preventDefault();
    input.current?.focus();
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      focusOn(event);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);
  return (
    <div role="search" className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Icon name="search" size={18} className="absolute start-3 top-3 text-muted" />
      <input
        ref={input}
        id={id}
        type="search"
        value={value}
        placeholder={label}
        autoComplete="off"
        maxLength={maxLength}
        aria-keyshortcuts={enabled ? '/' : undefined}
        className="peer h-10 w-full rounded-md border border-border bg-bg ps-10 pe-3 text-md text-text placeholder:text-muted"
        onChange={(event) => {
          onChange(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || value === '') return;
          event.preventDefault();
          onChange('');
        }}
      />
      {enabled && value === '' && (
        <kbd
          aria-hidden="true"
          className="pointer-events-none absolute end-3 top-2 rounded-sm border border-border px-2 font-sans text-sm text-muted peer-focus:hidden max-lg:hidden"
        >
          /
        </kbd>
      )}
    </div>
  );
}
