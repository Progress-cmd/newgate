import { useEffect, useState } from 'react';
import { useStable } from '../lib/use-stable.ts';
import { SearchField } from './search-field.tsx';

/** Attente après la frappe avant de chercher. */
const SEARCH_DELAY_MS = 250;

/**
 * Recherche d'une appli dans la barre du haut. Le texte part 250 ms après la frappe ; la page le garde dans l'état
 * de l'historique, jamais dans l'adresse.
 */
export function HistorySearch({
  label,
  maxLength,
  pathname,
  q,
  onSearch,
  onClear,
}: {
  label: string;
  maxLength: number;
  pathname: string;
  /** Texte de la page affichée ; vide hors d'une recherche. */
  q: string;
  onSearch: (text: string) => void;
  onClear: () => void;
}) {
  const [typed, setTyped] = useState(q);
  // Un changement de page qui ne vient pas de la frappe remet le champ à ce que dit la page.
  const here = `${pathname}\n${q}`;
  const [synced, setSynced] = useState(here);
  const [sent, setSent] = useState<string | null>(null);
  if (here !== synced) {
    setSynced(here);
    setSent(null);
    if (q !== sent) setTyped(q);
  }

  const search = useStable((text: string) => {
    if (text === q) return;
    setSent(text);
    if (text === '') onClear();
    else onSearch(text);
  });
  useEffect(() => {
    const text = typed.trim();
    const timer = setTimeout(
      () => {
        search(text);
      },
      text === '' ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [typed, search]);

  return <SearchField label={label} value={typed} maxLength={maxLength} onChange={setTyped} />;
}
