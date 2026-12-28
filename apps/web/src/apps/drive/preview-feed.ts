// Ce qu'on écrit, envoyé au cadre d'aperçu du Markdown (D-129) : le dernier état seulement, une fois le précédent mis en
// forme. Un texte lourd s'envoie moins souvent : la page et le cadre peuvent partager leur fil.

export type PreviewState = 'waiting' | 'shown' | 'lost';

/** Sans réponse au bout de ce délai, l'aperçu est dit perdu ; une réponse tardive le rend. */
export const PREVIEW_LOST_MS = 15_000;
const MIN_WAIT_MS = 150;
const MAX_WAIT_MS = 4_000;
/** Repos laissé après chaque mise en forme, en multiple de sa durée. */
const REST = 3;
/** Au-delà, une mise en forme se sentirait sous les doigts : elle attend une pause dans la frappe. */
const HEAVY_MS = 100;

export interface PreviewFeed {
  attach: (send: (text: string) => void) => void;
  detach: () => void;
  /** Un nouveau cadre remplace le précédent. */
  restart: () => void;
  edited: () => void;
  /** Faux : l'aperçu est caché, rien ne sert de le tenir à jour. */
  setActive: (active: boolean) => void;
  /** Message du cadre, déjà reconnu comme venant de lui. */
  heard: (type: unknown) => void;
  subscribe: (listener: () => void) => () => void;
  getState: () => PreviewState;
}

export function createPreviewFeed(read: () => string): PreviewFeed {
  const listeners = new Set<() => void>();
  let state: PreviewState = 'waiting';
  let send: ((text: string) => void) | null = null;
  let active = false;
  let listening = false;
  let changed = true;
  /** Instant de l'envoi en cours de mise en forme. */
  let sentAt: number | null = null;
  let wait = MIN_WAIT_MS;
  let heavy = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let watch: ReturnType<typeof setTimeout> | undefined;

  const become = (value: PreviewState) => {
    if (state === value) return;
    state = value;
    for (const listener of listeners) listener();
  };
  /** Le temps compte tant qu'on attend quelque chose du cadre. */
  const watchFrame = () => {
    clearTimeout(watch);
    if (send === null || !active || (listening && sentAt === null)) return;
    watch = setTimeout(() => {
      become('lost');
    }, PREVIEW_LOST_MS);
  };
  const flush = () => {
    clearTimeout(next);
    next = undefined;
    if (send === null || !active || !listening || sentAt !== null || !changed) return;
    changed = false;
    sentAt = performance.now();
    send(read());
    watchFrame();
  };
  const plan = () => {
    if (next === undefined && changed && sentAt === null) next = setTimeout(flush, wait);
  };

  return {
    attach(to) {
      send = to;
      watchFrame();
      flush();
    },
    detach() {
      send = null;
      clearTimeout(next);
      clearTimeout(watch);
      next = undefined;
    },
    restart() {
      listening = false;
      changed = true;
      sentAt = null;
      become('waiting');
      watchFrame();
    },
    edited() {
      changed = true;
      if (heavy) {
        clearTimeout(next);
        next = undefined;
      }
      plan();
    },
    setActive(value) {
      if (active === value) return;
      active = value;
      watchFrame();
      flush();
    },
    heard(type) {
      if (type === 'live') {
        // Aussi après un rechargement du cadre : il a tout oublié.
        listening = true;
        changed = true;
        sentAt = null;
        become('waiting');
        watchFrame();
        flush();
      } else if (type === 'shown') {
        if (sentAt !== null) {
          const took = performance.now() - sentAt;
          heavy = took > HEAVY_MS;
          wait = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, REST * took));
        }
        sentAt = null;
        become('shown');
        watchFrame();
        plan();
      } else if (type === 'error') become('lost');
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getState: () => state,
  };
}
