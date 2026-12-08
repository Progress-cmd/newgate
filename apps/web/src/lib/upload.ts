// File de téléversement du drive (D-42) : dossiers créés d'abord (idempotent), puis chaque fichier en
// deux temps (réservation, contenu), 3 transferts à la fois. Un fichier déjà présent (même nom, même
// taille) est sauté : c'est la reprise d'un dossier interrompu.
import { ApiError, type DriveNode, parseRetryAfter, withRetryAfter } from './api.ts';
import type { Auth } from './auth.ts';

/** Ce que la file utilise du client API (ApiClient le fournit). */
export interface UploadApi {
  ensureDriveFolders: (
    parentId: string,
    paths: readonly string[],
  ) => Promise<Record<string, string>>;
  listDriveChildren: (
    folderId: string,
    cursor?: string,
  ) => Promise<{
    items: readonly Pick<DriveNode, 'kind' | 'name' | 'sizeBytes'>[];
    next: string | null;
  }>;
  startDriveUpload: (input: {
    parentId: string;
    name: string;
    sizeBytes: number;
  }) => Promise<{ uploadId: string }>;
}

export interface UploadItem {
  file: File;
  /** Dossier relatif à la cible (`''` pour la cible elle-même). */
  dir: string;
  /** Nom à donner (NFC) ; par défaut celui du fichier. */
  name?: string;
}

export interface UploadEntry {
  id: number;
  name: string;
  size: number;
  loaded: number;
  status: 'queued' | 'uploading' | 'done' | 'skipped' | 'error';
  error?: unknown;
}

/** Envoie le contenu d'une session ; rejette par une ApiError. */
export type ContentSender = (
  uploadId: string,
  file: File,
  onProgress: (loaded: number) => void,
) => Promise<void>;

export interface UploadQueue {
  add: (
    parentId: string,
    items: readonly UploadItem[],
    folders?: readonly string[],
  ) => Promise<void>;
  entries: () => readonly UploadEntry[];
  subscribe: (listener: () => void) => () => void;
}

const key = (name: string) => name.normalize('NFC').toLowerCase();

/** Limites d'un appel à /drive/folders/ensure : 500 chemins, corps sous 1 Mio (marge prise). */
const MAX_PATHS = 500;
const MAX_BATCH_CHARS = 512 * 1024;

/** Découpe les chemins de dossiers en lots acceptés par le serveur, dans l'ordre (parents d'abord). */
function batches(paths: readonly string[]): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let size = 2;
  for (const path of paths) {
    const cost = JSON.stringify(path).length + 1;
    if (current.length > 0 && (current.length >= MAX_PATHS || size + cost > MAX_BATCH_CHARS)) {
      out.push(current);
      current = [];
      size = 2;
    }
    current.push(path);
    size += cost;
  }
  if (current.length > 0) out.push(current);
  return out;
}

export function createUploadQueue(deps: {
  api: UploadApi;
  send: ContentSender;
  concurrency?: number;
}): UploadQueue {
  const concurrency = deps.concurrency ?? 3;
  let entries: UploadEntry[] = [];
  let nextId = 1;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of listeners) l();
  };
  const update = (id: number, patch: Partial<UploadEntry>) => {
    entries = entries.map((e) => (e.id === id ? { ...e, ...patch } : e));
    notify();
  };

  /** Fichiers présents d'un dossier : nom (sans casse, NFC) → taille. */
  const existing = new Map<string, Promise<Map<string, number>>>();
  function filesOf(folderId: string): Promise<Map<string, number>> {
    let found = existing.get(folderId);
    if (found === undefined) {
      found = (async () => {
        const sizes = new Map<string, number>();
        let cursor: string | undefined;
        do {
          const page = await withRetryAfter(() => deps.api.listDriveChildren(folderId, cursor));
          for (const n of page.items) if (n.kind === 'file') sizes.set(key(n.name), n.sizeBytes);
          cursor = page.next ?? undefined;
        } while (cursor !== undefined);
        return sizes;
      })();
      existing.set(folderId, found);
    }
    return found;
  }

  async function one(entry: UploadEntry, item: UploadItem, folderId: string): Promise<void> {
    try {
      const present = await filesOf(folderId);
      if (present.get(key(entry.name)) === entry.size) {
        update(entry.id, { status: 'skipped', loaded: entry.size });
        return;
      }
      update(entry.id, { status: 'uploading' });
      const { uploadId } = await withRetryAfter(() =>
        deps.api.startDriveUpload({ parentId: folderId, name: entry.name, sizeBytes: entry.size }),
      );
      await withRetryAfter(() =>
        deps.send(uploadId, item.file, (loaded) => {
          update(entry.id, { loaded });
        }),
      );
      present.set(key(entry.name), entry.size);
      update(entry.id, { status: 'done', loaded: entry.size });
    } catch (error) {
      update(entry.id, { status: 'error', error });
    }
  }

  return {
    async add(parentId, items, folders = []) {
      const dirs = [...new Set([...folders, ...items.map((i) => i.dir).filter((d) => d !== '')])];
      const ids: Record<string, string> = {};
      for (const batch of batches(dirs)) {
        Object.assign(
          ids,
          await withRetryAfter(() => deps.api.ensureDriveFolders(parentId, batch)),
        );
      }
      const jobs = items.map((item) => {
        const name = (item.name ?? item.file.name).normalize('NFC');
        const entry: UploadEntry = {
          id: nextId++,
          name,
          size: item.file.size,
          loaded: 0,
          status: 'queued',
        };
        entries = [...entries, entry];
        return { entry, item, folderId: item.dir === '' ? parentId : (ids[item.dir] ?? parentId) };
      });
      notify();
      let index = 0;
      const worker = async () => {
        while (index < jobs.length) {
          const job = jobs[index++];
          if (job !== undefined) await one(job.entry, job.item, job.folderId);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
    },
    entries: () => entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Transport du contenu : rend le statut, le type de problème (vide si succès) et `Retry-After`. */
export type ContentTransport = (
  uploadId: string,
  file: File,
  token: string | undefined,
  onProgress: (loaded: number) => void,
) => Promise<{ status: number; type: string; retryAfter?: number | undefined }>;

const PROBLEM_TYPE = /^\/problems\/[a-z0-9-]{1,64}$/;

/** Transport par XMLHttpRequest : seul moyen de suivre la progression d'un envoi. */
export const xhrTransport: ContentTransport = (uploadId, file, token, onProgress) =>
  new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/v1/drive/uploads/${encodeURIComponent(uploadId)}/content`);
    xhr.setRequestHeader('content-type', 'application/octet-stream');
    if (token !== undefined) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      onProgress(event.loaded);
    };
    xhr.onload = () => {
      let type = '';
      if (xhr.status >= 300) {
        try {
          const body = JSON.parse(xhr.responseText) as { type?: unknown };
          type = typeof body.type === 'string' && PROBLEM_TYPE.test(body.type) ? body.type : '';
        } catch {
          type = '';
        }
      }
      resolve({
        status: xhr.status,
        type: type || (xhr.status >= 300 ? '/problems/unknown' : ''),
        retryAfter: parseRetryAfter(xhr.getResponseHeader('retry-after')),
      });
    };
    xhr.onerror = () => {
      resolve({ status: 0, type: '/problems/network' });
    };
    xhr.send(file);
  });

/** Envoi du contenu avec le jeton courant ; sur 401, un seul renouvellement et un seul nouvel essai. */
export function createContentSender(deps: {
  auth: Pick<Auth, 'current' | 'renew'>;
  transport?: ContentTransport;
}): ContentSender {
  const transport = deps.transport ?? xhrTransport;
  return async (uploadId, file, onProgress) => {
    const sent = deps.auth.current()?.accessToken;
    let result = await transport(uploadId, file, sent, onProgress);
    if (result.status === 401) {
      const now = deps.auth.current();
      const token =
        now !== null && now.accessToken !== sent
          ? now.accessToken
          : (await deps.auth.renew())?.accessToken;
      if (token === undefined) throw new ApiError(401, '/problems/unauthenticated');
      result = await transport(uploadId, file, token, onProgress);
    }
    if (result.status < 200 || result.status >= 300) {
      throw new ApiError(result.status, result.type, result.retryAfter);
    }
  };
}
