// Séance d'écriture d'un texte, côté page (D-129) : enregistre tout seul, garde la main sur le fichier, et s'arrête dès
// qu'un enregistrement pourrait effacer le travail de quelqu'un d'autre. Sans écran : la page lit son état.
import { ApiError } from '../../lib/api.ts';

/** Après la dernière frappe. */
export const SAVE_DELAY_MS = 5_000;
/** Même si la frappe ne s'arrête pas. */
export const SAVE_MAX_WAIT_MS = 30_000;
/** Le serveur libère le fichier 2 minutes après la dernière prolongation. */
export const RENEW_MS = 30_000;
/** Sans frappe pendant ce temps, la main est rendue. */
export const IDLE_MS = 600_000;
const RETRY_MS = [5_000, 10_000, 20_000, 30_000];

export interface TextFormat {
  bom: boolean;
  lineEnding: 'lf' | 'crlf' | 'cr';
}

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
 * passe pas (taille, espace), le suivant peut-être.
 */
export type TextProblem =
  | { kind: 'changed' }
  | { kind: 'taken'; holder: string }
  | { kind: 'elsewhere' }
  | { kind: 'gone' }
  | { kind: 'refused'; error: unknown };

export interface TextState {
  phase: 'opening' | 'saved' | 'unsaved' | 'saving' | 'failed';
  /** Nul avec `failed` : le serveur n'a pas répondu, un nouvel essai est prévu. */
  problem: TextProblem | null;
}

export interface TextSession {
  getState(): TextState;
  subscribe(listener: () => void): () => void;
  start(): Promise<void>;
  /** Le texte vient de changer. */
  edited(): void;
  /** Vrai si tout est enregistré. */
  saveNow(): Promise<boolean>;
  /** Reprend sa propre séance, ouverte ailleurs. */
  takeOver(): Promise<void>;
  mayLose(): boolean;
  /** Enregistre puis rend le fichier ; faux, sans rien rendre, si du texte se perdrait. */
  close(): Promise<boolean>;
  /** Rend le fichier sans enregistrer. */
  abandon(): void;
}

/** Le serveur n'a peut-être pas reçu, ou pas pu : le même enregistrement peut réussir plus tard. */
const isPassing = (error: unknown): boolean =>
  !(error instanceof ApiError) ||
  error.status === 0 ||
  error.status === 401 ||
  error.status === 408 ||
  error.status === 429 ||
  error.status >= 500;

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
  let state: TextState = { phase: 'opening', problem: null };
  const listeners = new Set<() => void>();

  let session: string | null = null;
  let dirty = false;
  let closed = false;
  /** Un enregistrement est resté sans réponse : le serveur l'a peut-être fait. */
  let uncertain = false;
  let failures = 0;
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
    if (merged.phase === state.phase && merged.problem === state.problem) return;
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
  const fail = (problem: TextProblem | null) => {
    set({ phase: dirty || problem !== null ? 'failed' : 'saved', problem });
  };

  async function begin(take: boolean): Promise<boolean> {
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

  /** Vrai si le texte envoyé est enregistré. */
  async function saveOnce(renewed = false): Promise<boolean> {
    if (session === null) return false;
    set({ phase: 'saving' });
    dirty = false;
    try {
      const saved = await server.save(session, { contentId, text: read(), format });
      ({ contentId } = saved);
      uncertain = false;
      failures = 0;
      lastHeld = Date.now();
      unsavedSince = isDirty() ? Date.now() : null;
      set({ phase: isDirty() ? 'unsaved' : 'saved', problem: null });
      return true;
    } catch (error) {
      dirty = true;
      if (closed) return false;
      if (isPassing(error)) {
        uncertain = true;
        fail(null);
        const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] ?? 30_000;
        failures += 1;
        const asked = error instanceof ApiError ? (error.retryAfter ?? 0) * 1000 : 0;
        plan(Math.max(wait, asked));
        return false;
      }
      if (error instanceof ApiError && !renewed) {
        const written = error.type === '/problems/text-changed' ? error.details.written : undefined;
        if (written !== undefined && written !== contentId) {
          // Notre enregistrement était passé, seule sa réponse s'est perdue.
          contentId = written;
          return saveOnce(true);
        }
        // Séance échue, ou fermée par une restauration : une autre dira si le fichier est toujours là.
        if (error.status === 404) {
          try {
            return (await begin(false)) && (await saveOnce(true));
          } catch (refusal) {
            if (isPassing(refusal)) {
              fail(null);
              plan(RETRY_MS[0] ?? 5_000);
            } else fail(problemOf(refusal));
            return false;
          }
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
    if (session === null || blocked() || closed || isRunning()) return;
    const known = contentId;
    lastHeld = Date.now();
    try {
      const { contentId: current } = await server.renew(session);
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
      try {
        await begin(false);
      } catch (refusal) {
        if (!isPassing(refusal)) fail(problemOf(refusal));
      }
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
      if (!(await begin(take))) return;
      set({ phase: dirty ? 'unsaved' : 'saved', problem: null });
    } catch (error) {
      fail(problemOf(error));
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async start() {
      lastKey = Date.now();
      holdTimer = setInterval(() => {
        if (Date.now() - lastKey < IDLE_MS) void hold();
      }, RENEW_MS);
      await open(false);
    },
    edited() {
      if (closed) return;
      const now = Date.now();
      lastKey = now;
      dirty = true;
      unsavedSince ??= now;
      if (blocked()) return;
      if (state.phase !== 'saving' && state.phase !== 'opening') {
        set({ phase: 'unsaved', problem: null });
      }
      if (now - lastHeld > 1.5 * RENEW_MS) void hold();
      plan(Math.min(SAVE_DELAY_MS, Math.max(0, unsavedSince + SAVE_MAX_WAIT_MS - now)));
    },
    async saveNow() {
      await run();
      return !dirty;
    },
    async takeOver() {
      if (closed) return;
      await open(true);
      if (state.problem === null && dirty) await run();
    },
    mayLose: () => dirty || state.phase === 'saving',
    async close() {
      await run();
      if (dirty) return false;
      stop();
      return true;
    },
    abandon: stop,
  };
}
