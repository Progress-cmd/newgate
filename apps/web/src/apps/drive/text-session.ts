// Séance d'écriture d'un texte, côté page (D-129) : enregistre tout seul, garde la main sur le fichier, et s'arrête dès
// qu'un enregistrement pourrait effacer le travail de quelqu'un d'autre. Sans écran : la page lit son état.
import { ApiError, type TextFormat } from '../../lib/api.ts';

/** Après la dernière frappe. */
export const SAVE_DELAY_MS = 5_000;
/** Même si la frappe ne s'arrête pas. */
export const SAVE_MAX_WAIT_MS = 30_000;
/** Le serveur libère le fichier 2 minutes après la dernière prolongation. */
export const RENEW_MS = 30_000;
/** Sans frappe pendant ce temps, la main est rendue. */
export const IDLE_MS = 600_000;
const RETRY_MS = [5_000, 10_000, 20_000, 30_000];

/** Les appels de la séance, pour un fichier. */
export interface TextServer {
  begin(take: boolean): Promise<{ session: string; contentId: string }>;
  renew(session: string): Promise<{ contentId: string }>;
  save(
    session: string,
    input: { contentId: string; text: string; format: TextFormat },
  ): Promise<{ contentId: string }>;
  end(session: string): Promise<void>;
}

/**
 * Ce qui empêche d'enregistrer. `changed` : le fichier a un autre contenu ; `taken` : quelqu'un d'autre écrit ;
 * `elsewhere` : la même personne, ailleurs ; `gone` : plus de fichier, ou plus de droit ; `refused` : ce texte-là ne
 * passe pas (taille, espace), le suivant peut-être ; `closed` : ce fichier ne s'ouvre pas pour écrire.
 */
export type TextProblem =
  | { kind: 'changed' }
  | { kind: 'taken'; holder: string }
  | { kind: 'elsewhere' }
  | { kind: 'gone' }
  | { kind: 'refused'; error: unknown }
  | { kind: 'closed'; error: unknown };

export interface TextState {
  phase: 'opening' | 'saved' | 'unsaved' | 'saving' | 'failed';
  problem: TextProblem | null;
  /** Le serveur n'a pas répondu, ou pas pu ; vrai jusqu'au prochain enregistrement réussi, nouveaux essais compris. */
  stalled: boolean;
}

export interface TextSession {
  getState: () => TextState;
  subscribe: (listener: () => void) => () => void;
  /** `take` : reprendre sa propre séance si elle est ouverte ailleurs. */
  start: (take?: boolean) => Promise<void>;
  /** Le texte vient de changer. */
  edited: () => void;
  /** Vrai si tout est enregistré. */
  saveNow: () => Promise<boolean>;
  /** Reprend sa propre séance, ouverte ailleurs. */
  takeOver: () => Promise<void>;
  mayLose: () => boolean;
  /** Rend le fichier sans enregistrer : à faire quand plus rien ne se perd. */
  abandon: () => void;
}

/** Plus de place : attendre n'y change rien, quel que soit le statut (507, 429 ou 409). */
const FULL = new Set([
  '/problems/quota-exceeded',
  '/problems/daily-upload-limit',
  '/problems/too-many-items',
]);

/** Le serveur n'a peut-être pas reçu, ou pas pu : le même enregistrement peut réussir plus tard. */
const isPassing = (error: unknown): boolean =>
  !(error instanceof ApiError) ||
  (!FULL.has(error.type) &&
    (error.status === 0 ||
      error.status === 401 ||
      error.status === 408 ||
      error.status === 429 ||
      error.status >= 500));

function problemOf(error: unknown): TextProblem {
  if (error instanceof ApiError) {
    if (error.type === '/problems/text-changed') return { kind: 'changed' };
    if (error.type === '/problems/text-in-use') {
      return { kind: 'taken', holder: error.details.holder ?? '' };
    }
    if (error.type === '/problems/text-open-elsewhere') return { kind: 'elsewhere' };
    if (error.status === 404) return { kind: 'gone' };
  }
  return { kind: 'refused', error };
}

export function createTextSession(options: {
  server: TextServer;
  /** Contenu lu par la page. */
  base: { contentId: string; format: TextFormat };
  /** Le texte à l'écran. */
  read: () => string;
}): TextSession {
  const { server, read } = options;
  const { format } = options.base;
  let { contentId } = options.base;
  let state: TextState = { phase: 'opening', problem: null, stalled: false };
  const listeners = new Set<() => void>();

  let session: string | null = null;
  let dirty = false;
  let closed = false;
  /** Un enregistrement est resté sans réponse : le serveur l'a peut-être fait. */
  let uncertain = false;
  let failures = 0;
  let beginning: Promise<boolean> | null = null;
  let lastKey = 0;
  let lastHeld = 0;
  let unsavedSince: number | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let holdTimer: ReturnType<typeof setInterval> | undefined;

  const set = (next: Partial<TextState>) => {
    if (closed) return;
    const merged = { ...state, ...next };
    if (
      merged.phase === state.phase &&
      merged.problem === state.problem &&
      merged.stalled === state.stalled
    ) {
      return;
    }
    state = merged;
    for (const listener of listeners) listener();
  };
  // Lus par fonction après une attente : ils ont pu changer pendant ce temps.
  const isDirty = () => dirty;
  const isRunning = () => running !== null;
  const isClosed = () => closed;
  /** Seul un geste de la personne en sort. */
  const blocked = () => state.problem !== null && state.problem.kind !== 'refused';
  const plan = (delay: number) => {
    clearTimeout(saveTimer);
    if (!closed) saveTimer = setTimeout(() => void run(), delay);
  };
  const fail = (problem: TextProblem) => {
    unsavedSince = null;
    set({ phase: 'failed', problem, stalled: false });
  };
  /** Sans réponse utile : un nouvel essai est prévu, et lui seul ; les frappes n'en ajoutent pas. */
  const stall = (error: unknown) => {
    unsavedSince = null;
    set({ phase: 'failed', problem: null, stalled: true });
    const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] ?? 30_000;
    failures += 1;
    const asked = error instanceof ApiError ? (error.retryAfter ?? 0) * 1000 : 0;
    plan(Math.max(wait, asked));
  };

  /** Prend la main ; faux si le contenu n'est plus celui de l'écran. Rejette si le serveur refuse. */
  async function begin(take: boolean): Promise<boolean> {
    lastHeld = Date.now();
    const begun = await server.begin(take);
    if (closed) {
      void server.end(begun.session).catch(() => undefined);
      return false;
    }
    session = begun.session;
    lastHeld = Date.now();
    if (begun.contentId !== contentId) {
      fail({ kind: 'changed' });
      return false;
    }
    return true;
  }

  /** Une seule demande à la fois : deux se refuseraient l'une l'autre. */
  const begun = (take = false): Promise<boolean> =>
    (beginning ??= begin(take).finally(() => {
      beginning = null;
    }));

  const beginProblem = (error: unknown): TextProblem => {
    const problem = problemOf(error);
    return problem.kind === 'refused' ? { kind: 'closed', error } : problem;
  };

  /** Vrai si le texte envoyé est enregistré. */
  async function saveOnce(again = false): Promise<boolean> {
    set({ phase: 'saving' });
    if (session === null) {
      try {
        if (!(await begun())) return false;
      } catch (error) {
        if (isClosed()) return false;
        if (isPassing(error)) stall(error);
        else fail(beginProblem(error));
        return false;
      }
    }
    const held = session;
    if (held === null) return false;
    dirty = false;
    try {
      const saved = await server.save(held, { contentId, text: read(), format });
      ({ contentId } = saved);
      uncertain = false;
      failures = 0;
      lastHeld = Date.now();
      unsavedSince = isDirty() ? Date.now() : null;
      set({ phase: isDirty() ? 'unsaved' : 'saved', problem: null, stalled: false });
      return true;
    } catch (error) {
      dirty = true;
      if (isClosed()) return false;
      if (isPassing(error)) {
        uncertain = true;
        stall(error);
        return false;
      }
      if (error instanceof ApiError && !again) {
        const written = error.type === '/problems/text-changed' ? error.details.written : undefined;
        if (written !== undefined && written !== contentId) {
          // Notre enregistrement était passé, seule sa réponse s'est perdue.
          contentId = written;
          return saveOnce(true);
        }
        // Séance échue, ou fermée par une restauration : une autre dira si le fichier est toujours là.
        if (error.status === 404) {
          if (session === held) session = null;
          return saveOnce(true);
        }
      }
      fail(problemOf(error));
      return false;
    }
  }

  function run(): Promise<void> {
    clearTimeout(saveTimer);
    again = true;
    running ??= (async () => {
      while (again) {
        again = false;
        if (!dirty || blocked() || closed || !(await saveOnce())) break;
      }
    })().finally(() => {
      running = null;
      // Tapé pendant l'enregistrement : la même attente que d'habitude.
      if (dirty && state.phase === 'unsaved') plan(SAVE_DELAY_MS);
    });
    return running;
  }

  async function hold(): Promise<void> {
    if (blocked() || closed || isRunning()) return;
    const held = session;
    const known = contentId;
    lastHeld = Date.now();
    try {
      if (held === null) {
        await reopen();
        return;
      }
      const { contentId: current } = await server.renew(held);
      // Un enregistrement parti ou passé entre-temps explique la différence.
      const explained = current === contentId || known !== contentId || uncertain;
      if (!explained && !isRunning()) fail({ kind: 'changed' });
    } catch (error) {
      if (isPassing(error) || isRunning() || isClosed()) return;
      const problem = problemOf(error);
      if (problem.kind !== 'gone') {
        fail(problem);
        return;
      }
      if (session === held) session = null;
      await reopen();
    }
  }

  /** Demande la main, sans rien dire d'une panne passagère : le prochain enregistrement la redemande. */
  async function reopen(): Promise<void> {
    try {
      await begun();
    } catch (refusal) {
      if (!isPassing(refusal) && !isClosed()) fail(beginProblem(refusal));
    }
  }

  function stop(): void {
    set({ phase: dirty ? 'failed' : 'saved' });
    closed = true;
    clearTimeout(saveTimer);
    clearInterval(holdTimer);
    if (session !== null) void server.end(session).catch(() => undefined);
    session = null;
  }

  async function open(take: boolean): Promise<void> {
    try {
      if (!(await begun(take)) || isRunning()) return;
      set({ phase: dirty ? 'unsaved' : 'saved', problem: null, stalled: false });
    } catch (error) {
      if (isClosed()) return;
      if (!isPassing(error)) {
        fail(beginProblem(error));
        return;
      }
      // Rien de tapé, rien à perdre : la main se redemande à la première frappe.
      lastHeld = 0;
      if (isRunning()) return;
      set({ phase: dirty ? 'unsaved' : 'saved', problem: null });
    }
    if (dirty) plan(SAVE_DELAY_MS);
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async start(take = false) {
      lastKey = Date.now();
      holdTimer = setInterval(() => {
        if (Date.now() - lastKey < IDLE_MS) void hold();
      }, RENEW_MS);
      await open(take);
    },
    edited() {
      if (closed) return;
      const now = Date.now();
      lastKey = now;
      dirty = true;
      unsavedSince ??= now;
      if (blocked()) return;
      if (now - lastHeld > 1.5 * RENEW_MS) void hold();
      // En panne, le nouvel essai est déjà prévu : l'avancer à chaque touche enverrait tout le texte à chaque touche.
      if (state.stalled) return;
      if (state.phase === 'saved') set({ phase: 'unsaved' });
      plan(Math.min(SAVE_DELAY_MS, Math.max(0, unsavedSince + SAVE_MAX_WAIT_MS - now)));
    },
    async saveNow() {
      await run();
      return !dirty;
    },
    async takeOver() {
      if (closed) return;
      await beginning?.catch(() => false);
      await open(true);
      if (state.problem === null && dirty) await run();
    },
    mayLose: () => dirty || state.phase === 'saving',
    abandon: stop,
  };
}
