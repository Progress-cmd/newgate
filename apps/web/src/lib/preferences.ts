// Préférences d'affichage, gardées sur cet appareil. Jamais un nom ni un texte cherché : des valeurs d'une liste
// fermée, et les agendas masqués par leur identifiant, qui ne dit rien d'eux (D-117).
import { z } from './zod.ts';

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
  /** Agendas que cette personne ne veut pas voir. */
  hiddenCalendars: (user: string) => string[];
  hideCalendars: (user: string, calendarIds: readonly string[]) => void;
}

const HIDDEN_KEY = 'ng.pref.calendar.hidden';
/** Une seule personne : les identifiants de Stalwart se répètent d'un compte à l'autre. */
const hiddenSchema = z.object({
  user: z.string(),
  /** Un identifiant de Stalwart, ou les anniversaires des contacts (`BIRTHDAYS`). */
  calendars: z.array(z.string().regex(/^(?::birthdays|[A-Za-z0-9_-]{1,64})$/)).max(50),
});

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
    hiddenCalendars: (user) => {
      try {
        const kept = hiddenSchema.safeParse(JSON.parse(storage.getItem(HIDDEN_KEY) ?? 'null'));
        return kept.success && kept.data.user === user ? kept.data.calendars : [];
      } catch {
        return [];
      }
    },
    hideCalendars: (user, calendarIds) => {
      try {
        if (calendarIds.length === 0) storage.removeItem(HIDDEN_KEY);
        else storage.setItem(HIDDEN_KEY, JSON.stringify({ user, calendars: calendarIds }));
      } catch {
        // Stockage plein ou refusé : masqués le temps de la page.
      }
    },
  };
}
