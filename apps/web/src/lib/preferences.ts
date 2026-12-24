// Préférences d'affichage, gardées sur cet appareil. Jamais un nom de fichier, un identifiant ni un texte
// cherché : seulement des valeurs d'une liste fermée.

/** Valeurs admises ; la première est celle par défaut. */
const VALUES = {
  'drive.view': ['list', 'grid'],
  'drive.sort': ['name:asc', 'name:desc', 'modified:desc', 'modified:asc', 'size:desc', 'size:asc'],
  /** Panneau de détails, quand la fenêtre est assez large pour le garder à côté de la liste. */
  'drive.panel': ['open', 'closed'],
  /** Une ligne par échange dans Mail (D-108). */
  'mail.grouped': ['on', 'off'],
  /** Raccourcis d'une seule touche (WCAG 2.1.4 : on doit pouvoir les couper). */
  shortcuts: ['on', 'off'],
} as const;

export type PreferenceName = keyof typeof VALUES;
export type PreferenceValue<N extends PreferenceName> = (typeof VALUES)[N][number];

export interface Preferences {
  get: <N extends PreferenceName>(name: N) => PreferenceValue<N>;
  set: <N extends PreferenceName>(name: N, value: PreferenceValue<N>) => void;
  subscribe: (listener: () => void) => () => void;
}

const keyOf = (name: PreferenceName) => `ng.pref.${name}`;

export function createPreferences(storage: Storage): Preferences {
  const listeners = new Set<() => void>();
  // Ce qui est choisi vaut pour la session même si le navigateur refuse de l'écrire.
  const chosen = new Map<PreferenceName, string>();
  const read = (name: PreferenceName): string => {
    const known: readonly string[] = VALUES[name];
    const value = chosen.get(name) ?? storage.getItem(keyOf(name));
    return value !== null && known.includes(value) ? value : (known[0] ?? '');
  };
  return {
    get: (name) => read(name) as PreferenceValue<typeof name>,
    set: (name, value) => {
      if (read(name) === value) return;
      chosen.set(name, value);
      try {
        storage.setItem(keyOf(name), value);
      } catch {
        // Stockage plein ou refusé : la valeur reste en mémoire.
      }
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
