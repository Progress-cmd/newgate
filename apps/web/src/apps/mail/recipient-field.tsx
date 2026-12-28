import { cx, useAnnounce } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { type ComponentProps, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MailAddress } from '../../lib/api.ts';
import { useServices } from '../../lib/services.ts';
import { formatAddresses, parseAddresses } from './addresses.ts';

/** Attente après la frappe avant d'interroger les contacts. */
const DELAY_MS = 200;
const MIN_LENGTH = 2;
const MAX_SHOWN = 8;

/** Ce qui est en train d'être écrit : après le dernier séparateur, hors guillemets et chevrons. */
export function pending(text: string): { before: string; typed: string } {
  let quoted = false;
  let cut = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '"') quoted = !quoted;
    else if (!quoted && (text[i] === ',' || text[i] === ';')) cut = i + 1;
  }
  return { before: text.slice(0, cut), typed: text.slice(cut).trim() };
}

/** Contacts dont le nom ou l'adresse correspond. Un carnet injoignable ne gêne pas la rédaction. */
function useSuggestions(typed: string): MailAddress[] {
  const { api } = useServices();
  const [query, setQuery] = useState('');
  // Une adresse entière n'a besoin de personne.
  const wanted =
    typed.length < MIN_LENGTH || parseAddresses(typed).valid.length > 0 ? '' : typed.slice(0, 100);
  useEffect(() => {
    const timer = setTimeout(setQuery, wanted === '' ? 0 : DELAY_MS, wanted);
    return () => {
      clearTimeout(timer);
    };
  }, [wanted]);
  const found = useQuery({
    queryKey: ['contacts', 'suggestions', query],
    queryFn: () => api.listContacts({ query, limit: MAX_SHOWN }),
    enabled: query !== '',
    retry: false,
    staleTime: 60_000,
  });
  if (query === '' || query !== wanted) return [];
  return (found.data?.items ?? [])
    .flatMap(({ name, emails }) => emails.map(({ value }) => ({ name: name.full, email: value })))
    .slice(0, MAX_SHOWN);
}

/** Champ de destinataires : du texte libre, et les contacts proposés sous le champ (motif « combobox »). */
export function RecipientField({
  value,
  onValue,
  className,
  onKeyDown,
  onBlur,
  single = false,
  announce: say,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: string;
  onValue: (value: string) => void;
  /** Une seule personne : la choisir met son adresse seule dans le champ. */
  single?: boolean;
  /** Dans une fenêtre : ce qui y est dit, la page derrière ne l'étant pas. */
  announce?: (message: string) => void;
}) {
  const { t } = useTranslation();
  const announcePage = useAnnounce();
  const announce = say ?? announcePage;
  const listId = useId();
  const [focused, setFocused] = useState(false);
  /** Texte pour lequel la liste a été refermée. */
  const [dismissed, setDismissed] = useState<string | null>(null);
  const { before, typed } = single ? { before: '', typed: value.trim() } : pending(value);
  const found = useSuggestions(focused && props.readOnly !== true ? typed : '');
  const shown = dismissed === typed ? [] : found;
  const [active, setActive] = useState(-1);
  const key = shown.map((s) => s.email).join('\n');
  const [activeFor, setActiveFor] = useState(key);
  if (activeFor !== key) {
    setActiveFor(key);
    setActive(-1);
  }
  const open = shown.length > 0;
  useEffect(() => {
    if (shown.length > 0) announce(t('mail.compose.suggested', { count: shown.length }));
    // Dit quand la liste change, pas à chaque rendu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const choose = (address: MailAddress) => {
    if (single) {
      onValue(address.email);
      return;
    }
    const start = before === '' ? '' : `${before.trimEnd()} `;
    onValue(`${start}${formatAddresses([address])}, `);
  };

  return (
    <div className="relative">
      <input
        {...props}
        value={value}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${String(active)}` : undefined}
        className={className}
        onChange={(e) => {
          setDismissed(null);
          onValue(e.target.value);
        }}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        onKeyDown={(e) => {
          if (open && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              // -1 : le champ lui-même, entre la fin et le début de la liste.
              const count = shown.length + 1;
              setActive(((active + 1 + step + count) % count) - 1);
              return;
            }
            const chosen = shown[active];
            if (e.key === 'Enter' && chosen !== undefined) {
              e.preventDefault();
              choose(chosen);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setDismissed(typed);
              return;
            }
          }
          onKeyDown?.(e);
        }}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={t('mail.compose.suggestions')}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md border border-border bg-bg p-1 shadow-lg"
        >
          {shown.map((address, i) => (
            // Au clavier, c'est le champ qui choisit : le focus ne le quitte pas.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <div
              key={`${address.email} ${String(i)}`}
              id={`${listId}-${String(i)}`}
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              className={cx(
                'flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 rounded-sm px-3 py-1 [overflow-wrap:anywhere]',
                i === active ? 'bg-accent text-accent-text' : 'hover:bg-surface',
              )}
              onMouseDown={(e) => {
                // Le champ garde le focus.
                e.preventDefault();
              }}
              onClick={() => {
                choose(address);
              }}
            >
              <bdi>{address.name}</bdi>
              <bdi className={cx(i !== active && 'text-muted')}>{`<${address.email}>`}</bdi>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
