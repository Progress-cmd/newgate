import { useState } from 'react';
import { useStable } from '../../lib/use-stable.ts';

export interface Selection {
  selected: ReadonlySet<string>;
  /** Ajoute ou retire un élément ; il devient le départ d'une extension. */
  toggle: (id: string) => void;
  /** Étend du départ jusqu'à cet élément, dans l'ordre affiché. */
  range: (id: string) => void;
  /** Cet élément et aucun autre. */
  only: (id: string) => void;
  all: () => void;
  clear: () => void;
}

const NONE: ReadonlySet<string> = new Set();

/** Sélection parmi les éléments affichés (`ids`, dans leur ordre). Ce qui n'est plus affiché en sort. */
export function useSelection(ids: readonly string[]): Selection {
  const [stored, setSelected] = useState(NONE);
  const [anchor, setAnchor] = useState<string | null>(null);

  let selected = stored;
  if (stored.size > 0) {
    const shown = new Set(ids);
    const kept = [...stored].filter((id) => shown.has(id));
    if (kept.length < stored.size) {
      selected = kept.length === 0 ? NONE : new Set(kept);
      setSelected(selected);
    }
  }

  const only = useStable((id: string) => {
    setAnchor(id);
    setSelected(new Set([id]));
  });
  const toggle = useStable((id: string) => {
    setAnchor(id);
    setSelected((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  });
  const range = useStable((id: string) => {
    const from = anchor === null ? -1 : ids.indexOf(anchor);
    const to = ids.indexOf(id);
    if (from === -1 || to === -1) {
      only(id);
      return;
    }
    setSelected(new Set(ids.slice(Math.min(from, to), Math.max(from, to) + 1)));
  });
  const all = useStable(() => {
    setSelected(new Set(ids));
  });
  const clear = useStable(() => {
    setAnchor(null);
    setSelected((before) => (before.size === 0 ? before : NONE));
  });
  return { selected, toggle, range, only, all, clear };
}
