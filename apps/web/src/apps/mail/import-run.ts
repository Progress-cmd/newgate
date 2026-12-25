// Envoi des messages d'un fichier, par petits lots (D-106). Tout peut être coupé et repris : le serveur reconnaît
// ce qu'il a déjà rangé.
import { type ApiClient, ApiError, type ImportView, type Mailbox } from '../../lib/api.ts';
import { describeMessage, readMbox } from '../../lib/mbox.ts';
import { childOf, type Destination, type Plan, sourcesOf, stateOf } from './import-plan.ts';

/** Messages par lot au plus (limite du serveur), et taille visée : assez petit pour une connexion lente. */
const BATCH_MESSAGES = 200;
const BATCH_BYTES = 4 * 2 ** 20;
/** Essais d'une demande que le serveur rate sans dire quand revenir. */
const MAX_FAILURES = 8;
const RETRY_S = 5;
const MAX_RETRY_S = 60;
/** Coupures de suite avant de réduire un lot : un serveur qui refuse un envoi trop lent coupe la connexion. */
const MAX_CUTS = 3;
/** Essais d'un message seul que la connexion n'arrive pas à passer. */
const MAX_SLOW = 3;
/** Dossiers d'un même message au plus (limite du serveur). */
const MAX_FOLDERS = 100;
/** Messages laissés de côté nommés dans le bilan, par raison. */
const NAMED = 50;

type ImportApi = Pick<
  ApiClient,
  'createMailbox' | 'finishImport' | 'importMessages' | 'knownImportMessages' | 'listMailboxes'
>;

export interface RunProgress {
  /** Messages traités sur ceux du plan. */
  done: number;
  /** Part du fichier déjà traitée, de 0 à 1. */
  part: number;
  /** Attente en cours : connexion perdue, ou serveur qui demande de patienter. */
  waiting: 'network' | 'server' | null;
}

/** Pourquoi un message n'est pas parti : trop gros, connexion trop lente pour lui, ou illisible. */
export type AsideReason = 'tooLarge' | 'tooSlow' | 'unreadable';

export interface RunReport {
  view: ImportView;
  aside: Record<AsideReason, { count: number; subjects: string[] }>;
  /** Copies identiques d'un même message, que le serveur ne compte qu'une fois. */
  twins: number;
}

export interface RunOptions {
  api: ImportApi;
  file: File;
  plan: Plan;
  importId: string;
  /** L'import était déjà ouvert : ne pas renvoyer ce qu'il a déjà reçu. */
  resumed: boolean;
  maxBytes: number;
  signal: AbortSignal;
  onProgress: (progress: RunProgress) => void;
  /** Se résout tout de suite, sauf en pause. */
  whenResumed: () => Promise<void>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/** Attente quand le serveur n'en donne pas : de plus en plus longue s'il échoue de suite. */
const pauseAfter = (failures: number) =>
  Math.min(MAX_RETRY_S, RETRY_S * 2 ** Math.max(0, failures - 1));

const sleepFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });

/** Dossiers du plan, créés s'il le faut ; relancé, il retrouve ceux qu'il a déjà créés. */
export async function ensureFolders(
  api: Pick<ApiClient, 'createMailbox' | 'listMailboxes'>,
  destinations: Iterable<Destination>,
): Promise<(destination: Destination) => string> {
  let boxes: Mailbox[] = await api.listMailboxes();
  const ids = new Map<string, string>();
  for (const destination of destinations) {
    if ('box' in destination) {
      if (!boxes.some((box) => box.id === destination.box)) {
        throw new ApiError(404, '/problems/not-found');
      }
      continue;
    }
    let parent: string | null = null;
    for (const name of destination.create) {
      let box = childOf(boxes, parent, name);
      if (box === undefined) {
        try {
          box = await api.createMailbox(name, parent ?? undefined);
          boxes.push(box);
        } catch (error) {
          // Créé entre-temps, ailleurs.
          if (!(error instanceof ApiError) || error.type !== '/problems/mailbox-name-taken') {
            throw error;
          }
          boxes = await api.listMailboxes();
          box = childOf(boxes, parent, name);
          if (box === undefined) throw error;
        }
      }
      parent = box.id;
    }
    ids.set(destination.create.join('/'), parent ?? '');
  }
  return (destination) =>
    'box' in destination ? destination.box : (ids.get(destination.create.join('/')) ?? '');
}

interface Item {
  raw: Uint8Array<ArrayBuffer>;
  receivedAt: string;
  subject: string;
  targets: Destination[];
  seen: boolean;
  flagged: boolean;
  answered: boolean;
}

type Addressed = Omit<Item, 'subject' | 'targets'> & { mailboxIds: string[]; draft: boolean };

/** Lot au format du serveur : longueur de l'en-tête, en-tête JSON, puis les messages bout à bout. */
export function encodeBatch(items: readonly Addressed[]): Blob {
  const header = new TextEncoder().encode(
    JSON.stringify({
      messages: items.map(({ raw, ...rest }) => ({ ...rest, size: raw.length })),
    }),
  );
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, header.length);
  return new Blob([length, header, ...items.map((item) => item.raw)]);
}

async function fingerprint(raw: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function runImport(options: RunOptions): Promise<RunReport> {
  const { api, file, plan, importId, signal, onProgress } = options;
  const sleep = options.sleep ?? sleepFor;
  let done = 0;
  let part = 0;
  let waiting: RunProgress['waiting'] = null;
  const report = () => {
    onProgress({ done, part, waiting });
  };

  /** Insiste tant que la panne est passagère : connexion coupée, serveur occupé. */
  async function insist<T>(ask: () => Promise<T>, maxCuts = Infinity): Promise<T> {
    for (let failures = 0, cuts = 0; ;) {
      await options.whenResumed();
      signal.throwIfAborted();
      try {
        const answer = await ask();
        if (waiting !== null) {
          waiting = null;
          report();
        }
        return answer;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const offline = error.status === 0;
        const busy = [429, 502, 503, 504].includes(error.status);
        // 507, boîte pleine : attendre n'y change rien.
        const final = error.status < 500 || error.status === 507;
        if (!offline && !busy && final) throw error;
        if (!offline && !busy && (failures += 1) >= MAX_FAILURES) throw error;
        cuts = offline ? cuts + 1 : 0;
        if (cuts >= maxCuts) throw error;
        waiting = offline ? 'network' : 'server';
        report();
        await sleep((error.retryAfter ?? pauseAfter(failures)) * 1000, signal);
      }
    }
  }

  const used = new Set(plan.values());
  let idOf = await insist(() => ensureFolders(api, used));
  const boxes = await insist(() => api.listMailboxes());
  const purged = new Set(
    boxes.filter(({ role }) => role === 'trash' || role === 'junk').map(({ id }) => id),
  );
  const drafts = boxes.find(({ role }) => role === 'drafts')?.id;
  const aside: RunReport['aside'] = {
    tooLarge: { count: 0, subjects: [] },
    tooSlow: { count: 0, subjects: [] },
    unreadable: { count: 0, subjects: [] },
  };
  const setAside = (reason: AsideReason, subject: string) => {
    aside[reason].count += 1;
    if (aside[reason].subjects.length < NAMED) aside[reason].subjects.push(subject);
  };

  const address = ({ raw, receivedAt, seen, flagged, answered, targets }: Item): Addressed => {
    const all = [...new Set(targets.map(idOf))];
    // Corbeille et Indésirables ne se partagent pas : le serveur le refuserait.
    const lasting = all.filter((id) => !purged.has(id)).slice(0, MAX_FOLDERS);
    const mailboxIds = lasting.length > 0 ? lasting : all.slice(0, 1);
    const draft = drafts !== undefined && mailboxIds.includes(drafts);
    return { raw, receivedAt, mailboxIds, seen, flagged, answered, draft };
  };

  async function send(items: readonly Item[], refiled = false, slow = 0): Promise<void> {
    const [first] = items;
    if (first === undefined) return;
    const alone = items.length === 1;
    try {
      await insist(() => api.importMessages(importId, encodeBatch(items.map(address))), MAX_CUTS);
      done += items.length;
      report();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.status === 404 && !refiled) {
        // Un dossier a disparu entre-temps : recréé s'il l'avait été ici, sinon l'import s'arrête.
        idOf = await insist(() => ensureFolders(api, used));
        return send(items, true);
      }
      if (![0, 400, 408, 413].includes(error.status)) throw error;
      // Connexion perdue : attendre son retour avant de juger que l'envoi était trop lent.
      if (error.status === 0) await insist(() => api.listMailboxes());
      if (alone) {
        if (error.status === 413) setAside('tooLarge', first.subject);
        else if (error.status === 400) setAside('unreadable', first.subject);
        else if (slow + 1 >= MAX_SLOW) setAside('tooSlow', first.subject);
        else return send(items, refiled, slow + 1);
        return;
      }
      // Lot trop lourd pour l'offre ou la connexion, ou qui porte un message refusé : deux plus petits.
      const half = Math.ceil(items.length / 2);
      await send(items.slice(0, half), refiled);
      await send(items.slice(half), refiled);
    }
  }

  async function flush(items: readonly Item[]): Promise<void> {
    if (!options.resumed || items.length === 0) return send(items);
    const prints = await Promise.all(items.map((item) => fingerprint(item.raw)));
    const known = new Set(await insist(() => api.knownImportMessages(importId, prints)));
    const fresh = items.filter((_item, i) => !known.has(prints[i] ?? ''));
    done += items.length - fresh.length;
    report();
    return send(fresh);
  }

  let batch: Item[] = [];
  let size = 0;
  /** Fin du dernier message lu, en part du fichier. */
  let sent = 0;
  for await (const entry of readMbox(file, { maxBytes: options.maxBytes, signal })) {
    const facts = describeMessage(entry);
    if (facts.mozilla?.expunged === true || entry.size === 0) continue;
    const targets = sourcesOf(facts, file.name).flatMap(({ key }) => plan.get(key) ?? []);
    if (targets.length === 0) continue;
    if (!entry.complete) {
      setAside('tooLarge', facts.subject);
      continue;
    }
    if (batch.length === BATCH_MESSAGES || (batch.length > 0 && size + entry.size > BATCH_BYTES)) {
      await flush(batch);
      batch = [];
      size = 0;
      part = sent;
      report();
    }
    batch.push({
      raw: entry.raw,
      receivedAt: facts.receivedAt ?? `${new Date().toISOString().slice(0, 19)}Z`,
      subject: facts.subject,
      targets,
      ...stateOf(facts),
    });
    size += entry.size;
    sent = entry.end / Math.max(1, file.size);
  }
  await flush(batch);
  part = 1;
  report();
  const view = await insist(() => api.finishImport(importId));
  // Après une reprise, les comptes du serveur portent aussi sur les envois d'avant.
  const twins = options.resumed ? 0 : done - view.imported - view.existing - view.refused;
  return { view, aside, twins: Math.max(0, twins) };
}

/** Clôt un import, ou l'annule : le serveur retire ses messages par étapes, et rend la main entre deux. */
export async function closeImport(
  ask: () => Promise<ImportView>,
  signal: AbortSignal,
  sleep = sleepFor,
): Promise<ImportView> {
  for (let failures = 0; ;) {
    signal.throwIfAborted();
    try {
      const view = await ask();
      if (view.state !== 'cancelling') return view;
      failures = 0;
    } catch (error) {
      // 429 et 503 : un lot envoyé juste avant se termine.
      const passing = error instanceof ApiError && [0, 429, 502, 503, 504].includes(error.status);
      if (!passing || (failures += 1) >= MAX_FAILURES) throw error;
      await sleep((error.retryAfter ?? RETRY_S) * 1000, signal);
    }
  }
}
