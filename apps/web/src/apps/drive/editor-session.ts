// Conversation avec l'éditeur Office (D-85, D-86), par messages entre fenêtres. Son but : ne jamais
// laisser croire qu'un texte est enregistré quand il ne l'est pas.
//
// Collabora n'aide pas. Quand core refuse un enregistrement, il annonce à l'appli « success: true »
// puis « Modified: false », car sa copie locale, elle, est à jour ; le refus ne s'affiche que chez lui.
// Arrêté net, il n'envoie rien. Seule preuve d'un enregistrement dans NewGate : la date donnée par
// `core`, strictement plus récente que la précédente. Tout le reste est une attente, puis une alerte.
// Messages mesurés sur l'image épinglée : à remesurer à chaque changement d'image.
import { ApiError } from '../../lib/api.ts';
import { type EditorPeers, joinPeers } from './editor-peers.ts';

/** Sans aucun message pendant ce délai, l'éditeur est dit muet. */
export const SILENCE_MS = 30_000;
/** Document toujours pas ouvert, messages ou non. Un gros fichier prend du temps. */
export const LOAD_MS = 180_000;
/** Délai pour confirmer un enregistrement ; au-delà, le texte est annoncé comme non enregistré. */
export const CONFIRM_MS = 10_000;
/** Texte modifié depuis ce temps : un enregistrement est demandé, qui sert aussi à sonder l'éditeur. */
export const PROBE_MS = 30_000;
/** Attente de l'éditeur à la fermeture quand rien n'est à enregistrer, ou qu'un refus est déjà affiché. */
export const SETTLED_MS = 3_000;
/**
 * Un jeton refusé avant son échéance, à cette marge près, a été retiré : en demander un autre annulerait
 * la révocation.
 */
export const EXPIRY_MARGIN_MS = 5 * 60_000;
/**
 * Écart minimal entre deux renouvellements. L'échéance se compare à l'heure du poste : très en avance,
 * elle ferait passer tout jeton retiré pour un jeton expiré.
 */
export const RENEWAL_GAP_MS = 60 * 60_000;
/** Écart minimal entre deux questions au serveur de l'éditeur sur la saisie en cours. */
export const ACTIVITY_MS = 1_000;
/**
 * Rythme auquel l'appli demande à l'éditeur si l'utilisateur vient d'agir. Sa page répond seule, sans
 * son serveur : une cellule tapée juste avant la fermeture de l'onglet doit être connue à temps.
 */
export const STATE_MS = 250;
/** Après une action de l'utilisateur, silence du serveur au bout duquel la frappe est dite en danger. */
export const UNHEARD_MS = 3_000;
/** Attente de l'état d'une cellule à la fermeture. Aucune réponse pour une très grande sélection. */
export const CELL_MS = 1_500;
/**
 * L'éditeur ignore parfois la demande de rouvrir la cellule (mesuré, environ une fois sur dix) : nouvel
 * essai après ce délai, deux fois, avant de conclure à une formule fausse. Une fenêtre de correction,
 * elle, empêche toujours de rouvrir.
 */
export const REOPEN_MS = 300;
const REOPEN_TRIES = 2;
/** Délai pour préparer une copie. */
export const COPY_MS = 20_000;

/**
 * unsaved : enregistrement refusé ou sans réponse. expired : accès retiré ou expiré, document encore ouvert.
 * withdrawn, reduced : core a coupé l'éditeur, le droit étant retiré ou réduit à la lecture (D-128).
 */
export type EditorAlert = 'unsaved' | 'expired' | 'withdrawn' | 'reduced';

/** L'éditeur n'est plus relié au document : rien ne peut plus en sortir, ni enregistrement ni copie. */
export const isCutOff = (alert: EditorAlert | null): boolean =>
  alert === 'withdrawn' || alert === 'reduced';

export interface EditorState {
  phase: 'loading' | 'ready' | 'silent' | 'failed';
  /** Du texte présent dans l'éditeur n'est pas, ou peut-être pas, dans NewGate. */
  unsaved: boolean;
  alert: EditorAlert | null;
  /** L'éditeur a relu ou fermé le document avant l'enregistrement : du texte a pu disparaître. */
  interrupted: boolean;
  /** Nouvel essai d'enregistrement demandé par l'utilisateur. */
  saving: boolean;
  /** Ce nouvel essai a échoué, et rien n'a été enregistré depuis. */
  retryFailed: boolean;
  copy: 'idle' | 'preparing' | 'failed';
}

export interface EditorSession {
  getState: () => EditorState;
  subscribe: (listener: () => void) => () => void;
  start: () => void;
  stop: () => void;
  /**
   * Fermer maintenant perdrait-il du texte ? Non enregistré, ou pas encore dans le document : cellule
   * en cours de saisie, nouveau commentaire ouvert.
   */
  mayLose: () => boolean;
  /** Enregistre ce qui ne l'est pas. Vrai : la page peut se fermer sans rien perdre. */
  flush: () => Promise<boolean>;
  /**
   * La page part sans question : enregistrer tout de suite, cellule ouverte comprise. Aucune réponse de
   * l'éditeur n'arrivera à temps pour un examen.
   */
  saveNow: () => void;
  /** Fait télécharger le document tel qu'il est dans l'éditeur, enregistré ou non. */
  downloadCopy: (format: string) => void;
  /** Nouvel essai, même si l'éditeur croit le texte enregistré. */
  retrySave: () => void;
  /** L'utilisateur a lu l'avis d'interruption. */
  dismiss: () => void;
  /** Rend le clavier au document. */
  focusDocument: () => void;
  /** Appelé quand l'utilisateur demande, depuis la barre de l'éditeur, à revenir à l'appli. */
  onExit: (listener: () => void) => void;
}

export interface EditorSessionOptions {
  fileId: string;
  /** Origine exacte de l'éditeur : seule écoutée, seule destinataire. */
  editorOrigin: string;
  /** Échéance du jeton remis à l'éditeur, en millisecondes. */
  accessTokenTtl: number;
  /** Le dernier enregistrement du document, ouvert ailleurs, a été refusé. */
  refusedSave: boolean;
  /** Textes affichés par l'éditeur : bouton qui ramène à l'appli, refus d'un enregistrement, droit retiré ou réduit. */
  labels: { exit: string; refused: string; withdrawn: string; reduced: string };
  frame: () => Window | null;
  renewToken: () => Promise<{ accessToken: string; accessTokenTtl: number }>;
  /** Le serveur de l'appli répond-il ? Il est joint par le même réseau que l'éditeur. */
  reachable: () => Promise<boolean>;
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

/** Téléphone ou tablette : l'éditeur y ouvre en lecture, et le système ferme sans question. */
export const isTouchScreen = () =>
  typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(pointer: coarse)').matches;

/** Aide de l'éditeur : entrées vers des sites extérieurs, ou vers des pages que la liste blanche ferme. */
const HIDDEN_BUTTONS = ['forum', 'report-an-issue', 'latestupdates', 'feedback', 'server-audit'];
/** Les mêmes dans les menus de l'affichage compact : l'éditeur n'y donne pas partout le même identifiant. */
const HIDDEN_MENU_ITEMS = ['forum', 'report-an-issue', 'latestupdates', 'feedback', 'serveraudit'];

const EXIT_BUTTON = 'newgate-bar';
/** Flèche foncée sur un carreau blanc : la barre est claire en affichage compact, colorée avec le ruban. */
const EXIT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="4" fill="#fff"/><path d="M5 5h14M12 20V9M7 14l5-5 5 5" fill="none" stroke="#333" stroke-width="2"/></svg>';

export function createEditorSession(options: EditorSessionOptions): EditorSession {
  let state: EditorState = {
    phase: 'loading',
    unsaved: false,
    alert: null,
    interrupted: false,
    saving: false,
    retryFailed: false,
    copy: 'idle',
  };
  const listeners = new Set<() => void>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  /** Le document de l'éditeur diffère de sa propre copie locale. */
  let modified = false;
  /** Copie locale à jour, date de core attendue. */
  let awaiting = false;
  /** Un second enregistrement est parti avant la réponse du premier. */
  let crossed = false;
  let lastStored: number | null = null;
  /**
   * Texte tapé que l'éditeur n'a pas encore mis dans le document. Il n'en dit rien : la cellule ouverte
   * d'un tableur est « non modifiée », et un enregistrement l'oublie.
   */
  let typing = false;
  let spreadsheet = false;
  /** Dernière fois que cette saisie a été cherchée. */
  let soughtAt = -Infinity;
  /** Dernière question envoyée au serveur : une par seconde au plus. */
  let askedAt = -Infinity;
  let sought = false;
  /** Dernière action vue, et dernière question au serveur, sur la saisie, qui a eu sa réponse. */
  let actedLast = -Infinity;
  let answeredAt = -Infinity;
  /** Document déjà affiché dans cette session de l'éditeur : un nouvel affichage est une reconnexion. */
  let shown = false;
  /** Document déjà affiché dans cette page. */
  let everShown = false;
  /** Tout est enregistré, mais une saisie ouverte peut encore retenir la fermeture. */
  let finishing = false;
  /**
   * Examen de la cellule ouverte avant de partir. looking : y en a-t-il une ? checking : a-t-elle été
   * validée, ou retenue par une fenêtre de correction ?
   */
  let cell: 'looking' | 'checking' | null = null;
  /** Une cellule s'est refermée sans que l'on sache si elle a été validée. */
  let doubtful = false;
  /** Nouveaux essais faits pour voir la cellule rouverte. */
  let reopenTries = 0;
  /** Examen qui précède celui du départ : une action plus récente n'a été vue par aucun. */
  let checkedAt = -Infinity;
  /** Rien ne peut être tapé : la cellule ne se rouvrirait pas, et passerait pour une formule fausse. */
  let readOnly = false;
  /** Dernier message venu du serveur de l'éditeur, et non de sa seule page. */
  let heardAt = -Infinity;
  /** Depuis quand une action de l'utilisateur attend un signe du serveur. */
  let waitingSince: number | null = null;
  /** Le serveur ne répond plus : ce qui vient d'être tapé ne lui est peut-être pas parvenu. */
  let unheard = false;
  let reaching = false;
  /** Copie de sonde déjà demandée pour cette attente : elle coûte au serveur toute la sélection. */
  let probed = false;
  /** Second enregistrement déjà demandé pour cette fermeture. */
  let savedTwice = false;
  let renewing = false;
  let tokenEnd = options.accessTokenTtl;
  /** Dernier renouvellement, à l'horloge de la page : elle ne suit pas l'heure du poste. */
  let renewedAt = -Infinity;
  let exit: () => void = () => undefined;
  let peers: EditorPeers | null = null;
  let leaving: { promise: Promise<boolean>; resolve: (saved: boolean) => void } | null = null;

  function set(patch: Partial<EditorState>): void {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
    if (patch.unsaved !== undefined) peers?.remember(patch.unsaved);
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
    // Sur un document « non modifié », l'éditeur refuse l'enregistrement avant de valider la cellule
    // ouverte. Sans saisie en cours, cette commande ne fait rien (mesuré).
    if (how.terminateEdit === true && spreadsheet) {
      send('Send_UNO_Command', { Command: '.uno:AcceptFormula' });
    }
    send('Action_Save', {
      Notify: true,
      // Laisse la cellule en cours de saisie ouverte, sauf à la fermeture où son texte serait perdu.
      DontTerminateEdit: how.terminateEdit !== true,
      DontSaveIfUnmodified: how.always !== true,
    });
  }

  /** Tableur : une action est plus récente que la dernière réponse, une cellule a pu s'ouvrir. */
  const unseen = () => spreadsheet && !readOnly && actedLast > answeredAt;

  const mayLose = () => !isCutOff(state.alert) && (state.unsaved || typing || unheard || unseen());

  /** Collabora croit enregistré un texte refusé : sans l'y forcer, il répondrait « non modifié ». */
  const mustForce = () => state.alert !== null || (state.unsaved && !modified);

  /**
   * Cherche une saisie ouverte. Tableur : la sélection copiée est un tableau, sauf dans une cellule en
   * cours de saisie. Même format que les demandes de l'éditeur : leurs réponses peuvent se croiser.
   */
  function seekTyping(): void {
    soughtAt = Date.now();
    askedAt = soughtAt;
    sought = true;
    if (spreadsheet) copySelection();
    else send('Get_Comments');
  }

  /** Le serveur y répond en quelques millisecondes, sans effet sur le document, même en lecture. */
  function copySelection(): void {
    send('Action_Copy', { Mimetype: 'text/html,text/plain;charset=utf-8' });
  }

  function onCopied(content: string): void {
    const held = mayLose();
    answeredAt = soughtAt;
    const table = /<table/i.test(content);
    const open = !table && !/<img\b/i.test(content);
    if (cell !== null) {
      sought = false;
      onCell(table, open);
    } else if (spreadsheet) onTyping(open);
    // Une question peut attendre ce moment pour se fermer d'elle-même.
    if (held && !mayLose()) set({});
  }

  /** Valide la cellule ouverte, avec la preuve qu'elle l'a été, puis enregistre. */
  function closeCell(): void {
    cell = 'looking';
    reopenTries = 0;
    checkedAt = soughtAt;
    // Le clic sur « Retour » sort du cadre et valide la cellule : savoir si l'utilisateur vient de taper.
    // La page de l'éditeur répond avant son serveur (mesuré).
    send('Get_User_State');
    if (!sought) seekTyping();
    waitCell();
  }

  function waitCell(): void {
    after('cell', CELL_MS, () => {
      cell = null;
      store();
    });
  }

  function onCell(table: boolean, open: boolean): void {
    if (cell === 'looking') {
      if (typing) doubtful = true;
      typing = open;
      if (open || (table && doubtful)) {
        // Une formule fausse n'entre pas dans le document : l'éditeur ouvre une fenêtre, sans le dire,
        // et l'enregistrement réussit sans elle. Cette fenêtre empêche aussi de rouvrir une cellule.
        send('Send_UNO_Command', { Command: '.uno:AcceptFormula' });
        send('Send_UNO_Command', { Command: '.uno:SetInputMode' });
        cell = 'checking';
        seekTyping();
        waitCell();
        return;
      }
    } else if (!open && reopenTries < REOPEN_TRIES) {
      reopenTries += 1;
      cancel('cell');
      after('reopen', REOPEN_MS, () => {
        // La cellule est fermée : cette commande ne peut que la rouvrir.
        send('Send_UNO_Command', { Command: '.uno:SetInputMode' });
        seekTyping();
        waitCell();
      });
      return;
    } else if (!open) {
      cell = null;
      cancel('cell');
      typing = true;
      settle(false);
      return;
    }
    const entered = cell === 'checking' && typing;
    cell = null;
    cancel('cell');
    typing = false;
    doubtful = false;
    // L'éditeur peut dire « non modifié » juste avant de signaler la cellule : exiger une date.
    if (entered && !state.unsaved) set({ unsaved: true });
    store(entered);
  }

  function heard(): void {
    heardAt = Date.now();
    waitingSince = null;
    if (!unheard) return;
    unheard = false;
    // Une question posée pour cette seule raison n'a plus lieu d'être.
    set({});
  }

  /** L'utilisateur a agi : le serveur doit finir par le montrer. Sans cela, demander, puis le dire. */
  function listen(): void {
    if (waitingSince === null || state.unsaved) return;
    if (Date.now() - waitingSince < UNHEARD_MS) {
      // Dans un tableur, la recherche de la cellule ouverte copie déjà la sélection.
      if (!spreadsheet && !probed) {
        probed = true;
        copySelection();
      }
      return;
    }
    // Une très grande sélection, de cellules ou de texte, n'est jamais copiée (mesuré) : voir si le
    // réseau est là. Déjà dit : la copie envoyée attend le retour du serveur.
    if (reaching || unheard) return;
    reaching = true;
    const since = waitingSince;
    void options.reachable().then((up) => {
      reaching = false;
      if (waitingSince !== since) return;
      if (up) heard();
      else {
        unheard = true;
        copySelection();
      }
    });
  }

  function onTyping(found: boolean): void {
    sought = false;
    if (typing && !found) doubtful = true;
    typing = found;
    if (finishing) settle(!typing);
  }

  function watch(): void {
    after('activity', STATE_MS, () => {
      // Sans réponse en une seconde : sélection de cellules trop grande pour être copiée, donc aucune
      // saisie ; ou, dans un texte, commentaire ouvert que l'éditeur ne sait pas encore décrire (mesuré).
      if (sought && Date.now() - askedAt >= ACTIVITY_MS) {
        if (spreadsheet) answeredAt = soughtAt;
        else onTyping(true);
      }
      listen();
      send('Get_User_State');
      watch();
    });
  }

  function onActivity(elapsed: unknown): void {
    if (typeof elapsed !== 'number') return;
    const now = Date.now();
    // Horloge du poste reculée : ces dates ne valent plus rien.
    if (soughtAt > now) soughtAt = -Infinity;
    if (askedAt > now) askedAt = -Infinity;
    if (heardAt > now) heardAt = -Infinity;
    if (answeredAt > now) answeredAt = -Infinity;
    if (actedLast > now) actedLast = -Infinity;
    const actedAt = now - elapsed * 1000;
    actedLast = Math.max(actedLast, actedAt);
    if (actedAt > heardAt && waitingSince === null) {
      waitingSince = now;
      probed = false;
    }
    if (cell === 'looking' && actedAt > checkedAt && !readOnly && !isTouchScreen()) doubtful = true;
    // Pendant l'examen du départ, les réponses se confondraient : ne reposer qu'une question perdue.
    const free = (cell === null || cell === 'looking') && now - askedAt >= ACTIVITY_MS;
    if (actedAt > soughtAt && free) seekTyping();
  }

  /** Plus rien à enregistrer : la page peut se fermer, sauf si une saisie est encore ouverte. */
  function finish(): void {
    if (leaving === null) return;
    if (!typing) {
      settle(true);
      return;
    }
    finishing = true;
    seekTyping();
    after('leave', SETTLED_MS, () => {
      settle(false);
    });
  }

  function settle(saved: boolean): void {
    cancel('leave');
    cancel('cell');
    cancel('reopen');
    cell = null;
    finishing = false;
    const { resolve } = leaving ?? {};
    leaving = null;
    resolve?.(saved && !mayLose());
  }

  function raise(alert: EditorAlert): void {
    if (isCutOff(state.alert) || (state.alert !== null && alert === 'unsaved')) return;
    const first = state.alert === null;
    set({ alert });
    if (first && state.unsaved) peers?.refused();
  }

  function onRefused(): void {
    cancel('confirm');
    set({ saving: false, retryFailed: state.retryFailed || state.saving });
    raise('unsaved');
    settle(false);
  }

  function expectStored(): void {
    if (!timers.has('confirm')) after('confirm', CONFIRM_MS, onRefused);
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
    // Un accès retiré le reste, même si un autre onglet a pu enregistrer.
    const alert = state.alert === 'unsaved' ? null : state.alert;
    set({ unsaved: modified, alert, saving: false, retryFailed: false });
    if (!modified) finish();
    else if (leaving !== null) {
      save({ terminateEdit: true });
      expectStored();
    } else probe();
  }

  function onSaveAnswer(values: Values): void {
    const refused = values.cmd === 'storage';
    // Réponse à la demande de copie : elle ne dit rien d'un enregistrement.
    if (
      values.result === 'exportas' ||
      (state.copy === 'preparing' && values.success !== true && !refused)
    ) {
      if (values.result !== 'unmodified') {
        cancel('copy');
        set({ copy: values.success === true ? 'idle' : 'failed' });
        return;
      }
    }
    if (values.result === 'unmodified') {
      if (!state.unsaved) finish();
      else if (leaving !== null && modified && !savedTwice) {
        // Jugé avant que la cellule validée ne modifie le document (mesuré).
        savedTwice = true;
        save({ terminateEdit: true });
        expectStored();
      }
      return;
    }
    // Enregistré chez Collabora seulement ; s'il n'avait pas encore signalé la modification, elle compte.
    if (!state.unsaved) set({ unsaved: true });
    if (values.success === true) expectStored();
    else onRefused();
  }

  /**
   * Nouvelle session dans l'éditeur : ouverture, relance, arrêt, ou « Abandonner ». Le document n'a pas
   * forcément été relu ; un texte non enregistré peut y être encore, ou avoir disparu. La date qui suit
   * peut être plus récente sans rien prouver : le fichier a changé ailleurs.
   */
  function onFrameReady(): void {
    send('Host_PostmessageReady');
    shown = false;
    cancel('confirm');
    cancel('probe');
    modified = false;
    awaiting = false;
    crossed = false;
    lastStored = null;
    const lost = mayLose();
    typing = false;
    doubtful = false;
    cell = null;
    cancel('cell');
    cancel('reopen');
    if (!lost) return;
    set({ interrupted: true, saving: false });
    settle(false);
  }

  /**
   * Document affiché : ouverture, relecture ou simple reconnexion (sans « Frame_Ready », texte gardé).
   * Un texte peut-être non enregistré l'est de nouveau, et seule une date de plus le prouve.
   */
  function onLoaded(): void {
    cancel('load');
    // Le texte affiché peut n'être enregistré nulle part : comme pour un autre onglet, un essai le dira.
    set({ phase: 'ready', ...(!everShown && options.refusedSave ? { unsaved: true } : {}) });
    everShown = true;
    // Dans la langue de l'appli : l'éditeur n'a pas traduit ces messages, et explique mal les deux derniers.
    send('Error_Messages', {
      list: [
        { type: 'saveprecondition', msg: options.labels.refused },
        { type: 'accessrevoked', msg: options.labels.withdrawn },
        { type: 'accessdowngraded', msg: options.labels.reduced },
      ],
    });
    send('Insert_Button', {
      id: EXIT_BUTTON,
      imgurl: `data:image/svg+xml;base64,${btoa(EXIT_ICON)}`,
      label: options.labels.exit,
      hint: options.labels.exit,
      insertBefore: 'save',
    });
    for (const id of HIDDEN_BUTTONS) send('Hide_Button', { id });
    for (const id of HIDDEN_MENU_ITEMS) send('Hide_Menu_Item', { id });
    if (!shown) {
      // Une action plus ancienne n'a pas pu ouvrir de cellule dans ce document.
      soughtAt = Date.now();
      answeredAt = soughtAt;
    } else if (spreadsheet) {
      // Reconnexion : la copie partie avant la coupure n'aura jamais de réponse, et une cellule a pu
      // rester ouverte. La chercher de nouveau, et retenir l'onglet jusqu'à la réponse.
      answeredAt = -Infinity;
      seekTyping();
    }
    shown = true;
    // Après une reconnexion, l'éditeur ne redit pas si le document est modifié (mesuré).
    modified = false;
    if (state.unsaved) recheck();
    peers?.opened();
    watch();
  }

  function recheck(): void {
    save({ always: true });
    cancel('confirm');
    expectStored();
  }

  /** Un autre onglet du même document dit que son texte n'est pas enregistré. */
  function onPeerUnsaved(): void {
    if (state.unsaved) return;
    set({ unsaved: true });
    if (state.phase === 'ready') recheck();
  }

  /** Dernier enregistrement avant de partir. */
  function store(force = false): void {
    save({ terminateEdit: true, always: force || mustForce() });
    if (state.unsaved && state.alert === null) {
      expectStored();
      return;
    }
    after('leave', SETTLED_MS, () => {
      if (!state.unsaved) settle(true);
      else if (state.alert !== null) settle(false);
      else expectStored();
    });
  }

  function onHidden(): void {
    if (document.visibilityState !== 'hidden' || state.phase !== 'ready') return;
    // Sur un ordinateur, changer d'onglet ne ferme pas la cellule en cours de saisie : la question de
    // fermeture suffit. Un téléphone peut fermer l'onglet sans la poser.
    const terminateEdit = typing && isTouchScreen();
    if (!state.unsaved && !terminateEdit) return;
    save({ terminateEdit, always: mustForce() });
    if (state.unsaved && state.alert === null) expectStored();
  }

  function onSessionClosed(reason: unknown): void {
    if (reason === 'AccessRevoked' || reason === 'AccessDowngraded') {
      // La cellule ou le commentaire en cours de saisie part avec l'éditeur.
      if (typing && !state.unsaved) set({ unsaved: true });
      raise(reason === 'AccessRevoked' ? 'withdrawn' : 'reduced');
      // Un départ commencé attend que la perte soit lue ; plus rien ne retient le suivant.
      settle(!state.unsaved);
      return;
    }
    if (!mayLose()) return;
    set({ interrupted: true });
    settle(false);
  }

  async function renew(): Promise<void> {
    if (renewing) return;
    const early = Date.now() < tokenEnd - EXPIRY_MARGIN_MS;
    if (early || performance.now() - renewedAt < RENEWAL_GAP_MS) {
      raise('expired');
      settle(false);
      return;
    }
    renewing = true;
    try {
      const { accessToken, accessTokenTtl } = await options.renewToken();
      tokenEnd = accessTokenTtl;
      renewedAt = performance.now();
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
    if (state.phase === 'silent' && timers.has('load')) set({ phase: 'loading' });
    const { id, values } = message;
    switch (id) {
      case 'App_LoadingStatus':
        if (values.Status === 'Frame_Ready') onFrameReady();
        else if (values.Status === 'Document_Loaded') onLoaded();
        else if (values.Status === 'Failed') set({ phase: 'failed' });
        heard();
        break;
      case 'Action_Load_Resp':
        if (values.success === false) set({ phase: 'failed' });
        break;
      case 'Doc_ModifiedStatus':
        heard();
        onModified(values.Modified === true);
        break;
      case 'Doc_LastModifiedTime':
        heard();
        onStored(Date.parse(String(values.LastModifiedTime)));
        break;
      case 'Doc_PartChanged':
        spreadsheet = values.DocType === 'spreadsheet';
        break;
      case 'Views_List':
        readOnly = Object.values(values).some(
          (view) =>
            (view as Values | null)?.IsCurrentView === true && (view as Values).ReadOnly === '1',
        );
        break;
      case 'Get_User_State_Resp':
        onActivity(values.Elapsed);
        break;
      case 'Action_Copy_Resp':
        heard();
        onCopied(String(values.content));
        break;
      case 'Get_Comments_Resp':
        onTyping(
          Array.isArray(values.Comments) &&
            values.Comments.some((comment: { Id?: unknown } | null) => comment?.Id === 'new'),
        );
        break;
      case 'Action_Save_Resp':
        heard();
        onSaveAnswer(values);
        break;
      case 'App_TokenExpired':
        void renew();
        break;
      case 'Session_Closed':
        onSessionClosed(values.Reason);
        break;
      case 'Clicked_Button':
        if (values.Id === EXIT_BUTTON) exit();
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
      document.addEventListener('visibilitychange', onHidden);
      peers = joinPeers(options.fileId, {
        unsaved: onPeerUnsaved,
        isUnsaved: () => state.unsaved,
      });
      after('load', LOAD_MS, () => {
        if (state.phase === 'loading') set({ phase: 'silent' });
      });
      after('silence', SILENCE_MS, () => {
        set({ phase: 'silent' });
      });
    },
    stop() {
      globalThis.removeEventListener('message', onMessage);
      document.removeEventListener('visibilitychange', onHidden);
      peers?.close();
      peers = null;
      for (const name of [...timers.keys()]) cancel(name);
    },
    mayLose,
    flush() {
      if (leaving !== null) return leaving.promise;
      if (state.phase !== 'ready' || isCutOff(state.alert)) return Promise.resolve(!mayLose());
      let resolve: (saved: boolean) => void = () => undefined;
      const promise = new Promise<boolean>((done) => {
        resolve = done;
      });
      leaving = { promise, resolve };
      savedTwice = false;
      if (spreadsheet) closeCell();
      else store();
      return promise;
    },
    saveNow() {
      if (leaving !== null || state.phase !== 'ready') return;
      save({ terminateEdit: true, always: mustForce() });
    },
    downloadCopy(format) {
      set({ copy: 'preparing' });
      send('Action_Export', { Format: format, Notify: true });
      after('copy', COPY_MS, () => {
        set({ copy: 'failed' });
      });
    },
    retrySave() {
      set({ saving: true });
      recheck();
    },
    dismiss() {
      set({ interrupted: false });
    },
    focusDocument() {
      send('Grab_Focus');
    },
    onExit(listener) {
      exit = listener;
    },
  };
}
