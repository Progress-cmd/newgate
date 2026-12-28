// Choix d'une personne ou d'un groupe de son espace : du texte, et une liste sous le champ (motif « combobox »).
import { Alert, cx } from '@newgate/ui';
import { useQuery } from '@tanstack/react-query';
import { type ComponentProps, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Member } from '../../lib/api.ts';
import { problemMessage } from '../../lib/problems.ts';
import { useServices } from '../../lib/services.ts';
import { Avatar } from './share-access.tsx';

/** Attente après la frappe avant d'interroger l'annuaire. */
const DELAY_MS = 200;
/** Longueur acceptée par le serveur (modules/identity). */
const MAX_LENGTH = 100;

export interface MemberChoice {
  text: string;
  /** Choisi dans la liste, ou désigné par son adresse entière ; nul tant qu'on cherche. */
  member: Member | null;
}

const NOBODY: readonly Member[] = [];

export function MemberField({
  value,
  onValue,
  helpId,
  announce,
  peopleOnly = false,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange'> & {
  value: MemberChoice;
  onValue: (value: MemberChoice) => void;
  /** Identifiant du texte qui dit que personne ne correspond. */
  helpId: string;
  /** Dit le nombre de réponses, dans la fenêtre qui contient le champ. */
  announce: (message: string) => void;
  /** Sans les groupes. */
  peopleOnly?: boolean;
}) {
  const { t } = useTranslation();
  const { api } = useServices();
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(-1);
  const wanted = value.member === null ? value.text.trim() : '';
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(setQuery, wanted === '' ? 0 : DELAY_MS, wanted);
    return () => {
      clearTimeout(timer);
    };
  }, [wanted]);
  const search = useQuery({
    queryKey: ['members', query],
    queryFn: () => api.searchMembers(query),
    enabled: query !== '',
    retry: false,
    staleTime: 60_000,
  });
  const settled = query !== '' && query === wanted;
  const answer = useMemo(
    () => search.data?.filter((m) => !peopleOnly || m.type === 'user'),
    [search.data, peopleOnly],
  );
  const found = settled ? (answer ?? NOBODY) : NOBODY;
  const nobody = settled && answer?.length === 0;
  const open = focused && !dismissed && found.length > 0;

  const key = found.map((m) => m.id).join('\n');
  const [activeFor, setActiveFor] = useState(key);
  if (activeFor !== key) {
    setActiveFor(key);
    setActive(-1);
  }
  useEffect(() => {
    if (found.length > 0) announce(t('drive.sharing.found', { count: found.length }));
    // Dit quand la liste change, pas à chaque rendu.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // Le focus reste dans le champ : c'est à nous de garder l'option active visible.
  useEffect(() => {
    if (active >= 0) {
      document.getElementById(`${listId}-${String(active)}`)?.scrollIntoView({ block: 'nearest' });
    }
  }, [active, listId]);
  // Une adresse entière désigne une seule personne : pas besoin de la choisir.
  const exact = found.find((m) => m.email?.toLowerCase() === wanted.toLowerCase());
  useEffect(() => {
    if (exact !== undefined) onValue({ text: value.text, member: exact });
  }, [exact, onValue, value.text]);

  const choose = (member: Member) => {
    onValue({ text: member.name, member });
  };

  return (
    <div className="relative">
      <input
        {...props}
        value={value.text}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? `${listId}-${String(active)}` : undefined}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={MAX_LENGTH}
        onChange={(e) => {
          setDismissed(false);
          onValue({ text: e.target.value, member: null });
        }}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        onKeyDown={(e) => {
          if (!open || e.nativeEvent.isComposing) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            // -1 : le champ lui-même, entre la fin et le début de la liste.
            const count = found.length + 1;
            setActive(((active + 1 + step + count) % count) - 1);
          } else if (e.key === 'Enter') {
            const chosen = found[active];
            if (chosen === undefined) return;
            e.preventDefault();
            choose(chosen);
          } else if (e.key === 'Escape') {
            // La liste d'abord, le dialogue ensuite.
            e.preventDefault();
            setDismissed(true);
          }
        }}
      />
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={t('drive.sharing.suggestions')}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-md border border-border bg-bg p-1 shadow-lg"
        >
          {found.map((member, i) => (
            // Au clavier, c'est le champ qui choisit : le focus ne le quitte pas.
            // eslint-disable-next-line jsx-a11y/click-events-have-key-events
            <div
              key={member.id}
              id={`${listId}-${String(i)}`}
              role="option"
              aria-selected={i === active}
              tabIndex={-1}
              className={cx(
                'flex min-h-12 cursor-pointer items-center gap-3 rounded-sm px-2 py-1 [overflow-wrap:anywhere]',
                i === active ? 'bg-tint' : 'hover:bg-surface',
              )}
              onMouseDown={(e) => {
                // Le champ garde le focus.
                e.preventDefault();
              }}
              onClick={() => {
                choose(member);
              }}
            >
              <Avatar {...member} />
              <span className="min-w-0">
                <bdi className="block">{member.name}</bdi>
                <bdi className="block text-sm text-muted">
                  {member.email ?? t('drive.sharing.group')}
                </bdi>
              </span>
            </div>
          ))}
        </div>
      )}
      <p id={helpId} role="status" className={nobody ? 'mt-1 text-sm text-muted' : ''}>
        {nobody && t('drive.sharing.nobody')}
      </p>
      {settled && search.isError && <Alert tone="error">{problemMessage(t, search.error)}</Alert>}
    </div>
  );
}
