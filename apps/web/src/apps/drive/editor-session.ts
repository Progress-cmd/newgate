// Conversation avec l'éditeur Office (D-85, D-86), par messages entre fenêtres. Son but : ne jamais
// laisser croire qu'un texte est enregistré quand il ne l'est pas.
//
// Collabora n'aide pas. Quand core refuse un enregistrement, il annonce à l'appli « success: true »
// puis « Modified: false », car sa copie locale, elle, est à jour ; le refus ne s'affiche que chez lui.
// Arrêté net, il n'envoie rien. Seule preuve d'un enregistrement dans NewGate : la date donnée par
// `core`, strictement plus récente que la précédente. Tout le reste est une attente, puis une alerte.
// Messages mesurés sur l'image épinglée : à remesurer à chaque changement d'image.
import { ApiError } from '../../lib/api.ts';

/** Sans aucun message pendant ce délai, l'éditeur est dit muet. */
export const SILENCE_MS = 30_000;
/** Délai pour confirmer un enregistrement ; au-delà, le texte est annoncé comme non enregistré. */
export const CONFIRM_MS = 10_000;
/** Texte modifié depuis ce temps : un enregistrement est demandé, qui sert aussi à sonder l'éditeur. */
export const PROBE_MS = 30_000;
/** Attente de l'éditeur à la fermeture quand rien n'est à enregistrer, ou qu'un refus est déjà affiché. */
export const SETTLED_MS = 3_000;
/** Délai pour préparer une copie. */
export const COPY_MS = 20_000;

/**
 * unsaved : enregistrement refusé ou sans réponse. expired : accès retiré ou expiré.
 * interrupted : l'éditeur s'est arrêté ou a rechargé le document avant l'enregistrement.
 */
export type EditorAlert = 'unsaved' | 'expired' | 'interrupted';

export interface EditorState {
  phase: 'loading' | 'ready' | 'silent' | 'failed';
  /** Du texte présent dans l'éditeur n'est pas, ou peut-être pas, dans NewGate. */
  unsaved: boolean;
  alert: EditorAlert | null;
  copy: 'idle' | 'preparing' | 'failed';
}

export interface EditorSession {
  getState: () => EditorState;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  stop: () => void;
  /** Enregistre ce qui ne l'est pas. Vrai : la page peut se fermer sans rien perdre. */
  flush: () => Promise<boolean>;
  /** Fait télécharger le document tel qu'il est dans l'éditeur, enregistré ou non. */
  downloadCopy: (format: string) => void;
  /** L'utilisateur a lu l'alerte d'interruption. */
  dismiss: () => void;
}

export interface EditorSessionOptions {
  /** Origine exacte de l'éditeur : seule écoutée, seule destinataire. */
  editorOrigin: string;
  frame: () => Window | null;
  renewToken: () => Promise<{ accessToken: string; accessTokenTtl: number }>;
}

type Values = Record<string, unknown>;

function parse(data: unknown): { id: string; values: Values } | null {
  if (typeof data !== 'string') return null;
  let message: unknown;
  try {
    message = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const { MessageId: id, Values: values } = message as { MessageId?: unknown; Values?: unknown };
  if (typeof id !== 'string') return null;
  return { id, values: typeof values === 'object' && values !== null ? (values as Values) : {} };
}

/** Le serveur a répondu non ; une panne ou une surcharge, elle, ne dit rien de l'accès. */
const isRefusal = (error: unknown) =>
  error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 429;

export function createEditorSession(options: EditorSessionOptions): EditorSession {
  let state: EditorState = { phase: 'loading', unsaved: false, alert: null, copy: 'idle' };
  const listeners = new Set<() => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Le document de l'éditeur diffère de sa propre copie locale. */
  let modified = false;
  /** Copie locale à jour, date de core attendue. */
  let awaiting = false;
  /** Un second enregistrement est parti avant la réponse du premier. */
  let crossed = false;
  let lastStored: number | null = null;
  let renewing = false;
  let leaving: { promise: Promise<boolean>; resolve: (saved: boolean) => void } | null = null;

  function set(patch: Partial<EditorState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  function cancel(name: string): void {
    clearTimeout(timers.get(name));
    timers.delete(name);
  }

  function after(name: string, ms: number, fn: () => void): void {
    cancel(name);
    timers.set(
      name,
      setTimeout(() => {
        timers.delete(name);
        fn();
      }, ms),
    );
  }

  function send(id: string, values: Values = {}): void {
    const message = JSON.stringify({ MessageId: id, SendTime: Date.now(), Values: values });
    options.frame()?.postMessage(message, options.editorOrigin);
  }

  function save(how: { terminateEdit?: boolean; always?: boolean } = {}): void {
    send('Action_Save', {
      Notify: true,
      // Laisse la cellule en cours de saisie ouverte, sauf à la fermeture où son texte serait perdu.
      DontTerminateEdit: how.terminateEdit !== true,
      DontSaveIfUnmodified: how.always !== true,
    });
  }

  function settle(saved: boolean): void {
    cancel('leave');
    const { resolve } = leaving ?? {};
    leaving = null;
    resolve?.(saved);
  }

  /** Une interruption reste affichée : un enregistrement suivant ne rend pas ce qui a disparu. */
  function raise(alert: EditorAlert): void {
    if (state.alert === null || (state.alert === 'unsaved' && alert !== 'unsaved')) set({ alert });
  }

  function expectStored(): void {
    if (timers.has('confirm')) return;
    after('confirm', CONFIRM_MS, () => {
      raise('unsaved');
      settle(false);
    });
  }

  function probe(): void {
    if (timers.has('probe')) return;
    after('probe', PROBE_MS, () => {
      if (!modified || state.alert !== null) return;
      save();
      expectStored();
    });
  }

  function onModified(next: boolean): void {
    if (next) {
      modified = true;
      if (!state.unsaved) set({ unsaved: true });
      probe();
      return;
    }
    if (!modified) return;
    modified = false;
    cancel('probe');
    crossed = awaiting;
    awaiting = true;
    expectStored();
  }

  function onStored(time: number): void {
    if (Number.isNaN(time)) return;
    const previous = lastStored;
    if (previous !== null && time <= previous) return;
    lastStored = time;
    // Première date : celle de l'ouverture.
    if (previous === null) return;
    cancel('confirm');
    if (crossed) {
      // La date peut être celle du premier des deux enregistrements. Un de plus lève le doute.
      crossed = false;
      save({ always: true });
      expectStored();
      return;
    }
    awaiting = false;
    const alert = state.alert === 'interrupted' ? state.alert : null;
    set({ unsaved: modified, alert });
    if (!modified) settle(true);
    else if (leaving !== null) {
      save({ terminateEdit: true });
      expectStored();
    } else probe();
  }

  function onSaveAnswer(values: Values): void {
    // Réponse à la demande de copie : elle ne dit rien d'un enregistrement.
    if (values.result === 'exportas' || (state.copy === 'preparing' && values.success !== true)) {
      if (values.result !== 'unmodified') {
        cancel('copy');
        set({ copy: values.success === true ? 'idle' : 'failed' });
        return;
      }
    }
    if (values.result === 'unmodified') {
      if (!state.unsaved) settle(true);
      return;
    }
    // Enregistré chez Collabora seulement ; s'il n'avait pas encore signalé la modification, elle compte.
    if (!state.unsaved) set({ unsaved: true });
    if (values.success === true) expectStored();
    else {
      cancel('confirm');
      raise('unsaved');
      settle(false);
    }
  }

  /** Le document vient d'être (re)chargé : ce qui n'était pas enregistré n'est plus dans l'éditeur. */
  function onFrameReady(): void {
    send('Host_PostmessageReady');
    cancel('confirm');
    cancel('probe');
    modified = false;
    awaiting = false;
    crossed = false;
    if (state.unsaved) {
      raise('interrupted');
      set({ unsaved: false });
      settle(false);
    }
  }

  function onSessionClosed(): void {
    if (!state.unsaved) return;
    raise('interrupted');
    settle(false);
  }

  async function renew(): Promise<void> {
    if (renewing) return;
    renewing = true;
    try {
      const { accessToken, accessTokenTtl } = await options.renewToken();
      send('Reset_Access_Token', { token: accessToken, ttl: String(accessTokenTtl) });
      // L'enregistrement en attente repart avec le nouveau jeton.
      cancel('confirm');
      if (state.unsaved) expectStored();
    } catch (error) {
      raise(isRefusal(error) ? 'expired' : 'unsaved');
      settle(false);
    } finally {
      renewing = false;
    }
  }

  function onMessage(event: MessageEvent): void {
    const frame = options.frame();
    if (frame === null || event.source !== frame || event.origin !== options.editorOrigin) return;
    const message = parse(event.data);
    if (message === null) return;
    cancel('silence');
    if (state.phase === 'silent') set({ phase: 'loading' });
    const { id, values } = message;
    switch (id) {
      case 'App_LoadingStatus':
        if (values.Status === 'Frame_Ready') onFrameReady();
        else if (values.Status === 'Document_Loaded') set({ phase: 'ready' });
        else if (values.Status === 'Failed') set({ phase: 'failed' });
        break;
      case 'Action_Load_Resp':
        if (values.success === false) set({ phase: 'failed' });
        break;
      case 'Doc_ModifiedStatus':
        onModified(values.Modified === true);
        break;
      case 'Doc_LastModifiedTime':
        onStored(Date.parse(String(values.LastModifiedTime)));
        break;
      case 'Action_Save_Resp':
        onSaveAnswer(values);
        break;
      case 'App_TokenExpired':
        void renew();
        break;
      case 'Session_Closed':
        onSessionClosed();
        break;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      globalThis.addEventListener('message', onMessage);
      after('silence', SILENCE_MS, () => {
        set({ phase: 'silent' });
      });
    },
    stop() {
      globalThis.removeEventListener('message', onMessage);
      for (const name of [...timers.keys()]) cancel(name);
    },
    flush() {
      if (leaving !== null) return leaving.promise;
      if (state.phase !== 'ready') return Promise.resolve(!state.unsaved);
      let resolve: (saved: boolean) => void = () => undefined;
      const promise = new Promise<boolean>((done) => {
        resolve = done;
      });
      leaving = { promise, resolve };
      save({ terminateEdit: true });
      if (state.unsaved && state.alert === null) expectStored();
      else {
        after('leave', SETTLED_MS, () => {
          if (!state.unsaved) settle(true);
          else if (state.alert !== null) settle(false);
          else expectStored();
        });
      }
      return promise;
    },
    downloadCopy(format) {
      set({ copy: 'preparing' });
      send('Action_Export', { Format: format, Notify: true });
      after('copy', COPY_MS, () => {
        set({ copy: 'failed' });
      });
    },
    dismiss() {
      set({ alert: null });
    },
  };
}
