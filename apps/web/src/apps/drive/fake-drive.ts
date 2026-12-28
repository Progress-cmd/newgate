// Drive en mémoire pour les tests de l'appli Fichiers.
import { screen } from '@testing-library/react';
import { vi } from 'vitest';
import {
  ApiError,
  type ApiClient,
  type ArchiveJob,
  type DocumentKind,
  type TextKind,
  type DriveListOptions,
  type DriveNode,
  type DriveSearchOptions,
  type DriveShare,
  type FileType,
  type Member,
} from '../../lib/api.ts';
import type { Preferences } from '../../lib/preferences.ts';
import type { ContentSender } from '../../lib/upload.ts';
import { renderApp } from '../../test-support.tsx';

const TYPES: Record<string, FileType> = {
  docx: 'document',
  xlsx: 'spreadsheet',
  pptx: 'presentation',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  txt: 'text',
};
const fold = (name: string) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const NOW = '2026-12-08T09:00:00.000Z';

export const CHLOE: Member = {
  type: 'user',
  id: '0193a000-0000-7000-9000-000000000001',
  name: 'Chloé Martin',
  email: 'chloe@acme.test',
};
export const HUGO: Member = {
  type: 'user',
  id: '0193a000-0000-7000-9000-000000000002',
  name: 'Hugo Durand',
  email: 'hugo@acme.test',
};
export const FAMILY: Member = {
  type: 'group',
  id: '0193a000-0000-7000-9000-000000000003',
  name: 'Famille',
  email: null,
};

/** Drive en mémoire, au comportement du serveur (noms sans casse, corbeille, 404). */
export function fakeDrive(editor = false) {
  const nodes = new Map<string, DriveNode>();
  const pending = new Map<string, { parentId: string; name: string; sizeBytes: number }>();
  let seq = 0;
  const newId = () => `0193a000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;
  const add = (
    kind: DriveNode['kind'],
    parentId: string | null,
    name: string,
    sizeBytes = 0,
    patch: Partial<DriveNode> = {},
  ) => {
    const node: DriveNode = {
      nodeId: newId(),
      kind,
      parentId,
      name,
      sizeBytes,
      createdAt: NOW,
      updatedAt: NOW,
      trashedAt: null,
      preview: null,
      scan: null,
      type: kind === 'file' ? (TYPES[name.split('.').at(-1) ?? ''] ?? 'other') : null,
      favorite: false,
      locked: false,
      macros: false,
      access: 'owner',
      owner: null,
      shared: false,
      trashedBy: null,
      ...patch,
    };
    nodes.set(node.nodeId, node);
    return node;
  };
  const root = add('root', null, '');
  const photos = add('folder', root.nodeId, 'Photos');
  add('file', root.nodeId, 'rapport.pdf', 1_234_000);
  add('file', root.nodeId, 'notes.txt', 300);

  /** Accès donnés sur un élément, sans ceux d'un dossier au-dessus. */
  const shares = new Map<string, DriveShare[]>();
  /** Un élément partagé par Chloé. */
  const addShared = (
    kind: 'folder' | 'file',
    name: string,
    access: 'viewer' | 'editor',
    parentId: string | null = null,
    patch: Partial<DriveNode> = {},
  ) =>
    add(kind, parentId, name, 0, {
      access,
      owner: { id: CHLOE.id, name: CHLOE.name },
      ...patch,
    });

  /** Compressions et extractions, que les tests font avancer. */
  const jobs: ArchiveJob[] = [];
  const startJob = (patch: Partial<ArchiveJob>) => {
    const job: ArchiveJob = {
      jobId: newId(),
      kind: 'extract',
      state: 'running',
      sourceId: null,
      sourceName: null,
      name: '',
      parentId: root.nodeId,
      resultId: null,
      doneBytes: 0,
      totalBytes: 0,
      skipped: [],
      skippedCount: 0,
      originalsTrashed: null,
      error: null,
      createdAt: NOW,
      ...patch,
    };
    jobs.unshift(job);
    return { ...job };
  };

  /** Vivant, et tous ses dossiers avec lui. */
  const live = (n: DriveNode): boolean => {
    const parent = n.parentId === null ? undefined : nodes.get(n.parentId);
    return n.trashedAt === null && (parent === undefined || live(parent));
  };
  const get = (id: string) => {
    const n = nodes.get(id);
    if (n === undefined || !live(n)) throw new ApiError(404, '/problems/not-found');
    return n;
  };
  const taken = (parentId: string, name: string, self?: string) =>
    [...nodes.values()].some(
      (n) =>
        n.parentId === parentId &&
        live(n) &&
        n.nodeId !== self &&
        n.name.toLowerCase() === name.toLowerCase(),
    );
  const sorted = (list: DriveNode[]) =>
    list
      .sort((a, b) =>
        a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1,
      )
      .map((n) => ({ ...n }));
  const ordered = (list: DriveNode[], { sort = 'name', order = 'asc' }: DriveListOptions) => {
    const value = (n: DriveNode) =>
      sort === 'size'
        ? String(n.sizeBytes).padStart(15, '0')
        : sort === 'modified'
          ? n.updatedAt
          : n.name;
    const way = order === 'asc' ? 1 : -1;
    return list
      .sort((a, b) =>
        a.kind === b.kind ? value(a).localeCompare(value(b)) * way : a.kind === 'folder' ? -1 : 1,
      )
      .map((n) => ({ ...n }));
  };
  const pathOf = (n: DriveNode) => {
    const path: { nodeId: string; name: string }[] = [];
    let c = n.parentId === null ? undefined : nodes.get(n.parentId);
    while (c !== undefined) {
      path.unshift({ nodeId: c.nodeId, name: c.name });
      c = c.parentId === null ? undefined : nodes.get(c.parentId);
    }
    return path;
  };

  const api: Partial<ApiClient> = {
    getDriveRoot: vi.fn(() => Promise.resolve({ ...root })),
    getDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        const n = get(id);
        return { ...n, path: pathOf(n) };
      }),
    ),
    listDriveChildren: vi.fn((id: string, _cursor?: string, options: DriveListOptions = {}) =>
      Promise.resolve({
        items: ordered(
          [...nodes.values()].filter(
            (n) =>
              n.parentId === id &&
              live(n) &&
              (options.type === undefined || n.type === options.type),
          ),
          options,
        ),
        next: null,
      }),
    ),
    searchDrive: vi.fn((q: string, options: DriveSearchOptions = {}) =>
      Promise.resolve({
        items: sorted(
          [...nodes.values()].filter(
            (n) =>
              n.kind !== 'root' &&
              live(n) &&
              fold(n.name).includes(fold(q)) &&
              (options.type === undefined || (n.type ?? n.kind) === options.type) &&
              (options.since === undefined || n.updatedAt >= options.since) &&
              (options.before === undefined || n.updatedAt < options.before) &&
              (options.owner === undefined ||
                (options.owner === 'me'
                  ? n.owner === null
                  : options.owner === 'others'
                    ? n.owner !== null
                    : n.owner?.id === options.owner)) &&
              (options.within === undefined || pathOf(n).some((p) => p.nodeId === options.within)),
          ),
        ).map((n) => ({ ...n, path: pathOf(n) })),
        next: null,
      }),
    ),
    listDriveRecent: vi.fn(() =>
      Promise.resolve({
        items: [...nodes.values()]
          .filter((n) => n.kind === 'file' && live(n))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((n) => ({ ...n, path: pathOf(n) })),
        next: null,
      }),
    ),
    listDriveFavorites: vi.fn(() =>
      Promise.resolve({
        items: sorted([...nodes.values()].filter((n) => n.favorite && live(n))).map((n) => ({
          ...n,
          path: pathOf(n),
        })),
        next: null,
      }),
    ),
    listDriveShared: vi.fn(() =>
      Promise.resolve({
        items: sorted(
          [...nodes.values()].filter((n) => n.owner !== null && n.parentId === null && live(n)),
        ).map((n) => ({ ...n, path: [] })),
        next: null,
      }),
    ),
    listDriveShares: vi.fn((id: string) => Promise.resolve([...(shares.get(id) ?? [])])),
    shareDriveNode: vi.fn<ApiClient['shareDriveNode']>((nodeId, subject, permission) =>
      Promise.resolve().then(() => {
        const who = [CHLOE, HUGO, FAMILY].find((m) => m.id === subject.id);
        if (who === undefined) throw new ApiError(422, '/problems/unknown-member');
        const others = (shares.get(nodeId) ?? []).filter((s) => s.subject.id !== who.id);
        shares.set(nodeId, [...others, { subject: who, permission, from: null }]);
        get(nodeId).shared = true;
      }),
    ),
    unshareDriveNode: vi.fn<ApiClient['unshareDriveNode']>((nodeId, subject) =>
      Promise.resolve().then(() => {
        const left = (shares.get(nodeId) ?? []).filter((s) => s.subject.id !== subject.id);
        shares.set(nodeId, left);
        get(nodeId).shared = left.some((s) => s.from === null);
      }),
    ),
    searchMembers: vi.fn((q: string, type?: Member['type']) =>
      Promise.resolve(
        [CHLOE, HUGO, FAMILY].filter(
          (m) =>
            (type === undefined || m.type === type) &&
            fold(`${m.name} ${m.email ?? ''}`).includes(fold(q)),
        ),
      ),
    ),
    startDriveCopy: vi.fn<ApiClient['startDriveCopy']>((nodeId) =>
      Promise.resolve().then(() =>
        startJob({
          kind: 'copy',
          sourceId: nodeId,
          sourceName: get(nodeId).name,
          name: get(nodeId).name,
        }),
      ),
    ),
    setDriveFavorite: vi.fn((id: string, favorite: boolean) =>
      Promise.resolve().then(() => {
        get(id).favorite = favorite;
      }),
    ),
    createDriveDocument: vi.fn((parentId: string, kind: DocumentKind | TextKind, name: string) =>
      Promise.resolve().then(() => {
        const full = `${name}.${{ text: 'txt', markdown: 'md' }[kind as string] ?? 'docx'}`;
        if (taken(parentId, full)) throw new ApiError(409, '/problems/name-taken');
        return { ...add('file', parentId, full, 3659) };
      }),
    ),
    openDriveEditor: vi.fn(() => new Promise<never>(() => undefined)),
    readDriveText: vi.fn(() => new Promise<never>(() => undefined)),
    createDriveFolder: vi.fn((parentId: string, name: string) =>
      Promise.resolve().then(() => {
        if (taken(parentId, name)) throw new ApiError(409, '/problems/name-taken');
        return { ...add('folder', parentId, name) };
      }),
    ),
    updateDriveNode: vi.fn((id: string, patch: { name?: string; parentId?: string }) =>
      Promise.resolve().then(() => {
        const n = get(id);
        const parentId = patch.parentId ?? n.parentId ?? '';
        const name = patch.name ?? n.name;
        if (taken(parentId, name, id)) throw new ApiError(409, '/problems/name-taken');
        Object.assign(n, { parentId, name });
        return { ...n };
      }),
    ),
    trashDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        get(id).trashedAt = NOW;
      }),
    ),
    listDriveTrash: vi.fn(() =>
      Promise.resolve({
        items: sorted([...nodes.values()].filter((n) => n.trashedAt !== null)),
        next: null,
      }),
    ),
    restoreDriveNode: vi.fn((id: string) =>
      Promise.resolve().then(() => {
        const n = nodes.get(id);
        if (n === undefined) throw new ApiError(404, '/problems/not-found');
        n.trashedAt = null;
        // Un dossier d'accueil encore à la corbeille : l'élément revient dans « Mes fichiers ».
        if (!live(n)) n.parentId = root.nodeId;
        return { ...n };
      }),
    ),
    emptyDriveTrash: vi.fn(() =>
      Promise.resolve().then(() => {
        const gone = [...nodes.values()].filter((n) => !live(n));
        for (const n of gone) nodes.delete(n.nodeId);
        return { deleted: gone.length };
      }),
    ),
    getDriveUsage: vi.fn(() =>
      Promise.resolve({
        usedBytes: 1_234_300,
        reservedBytes: 0,
        limitBytes: 5_000_000_000,
        maxFileBytes: 20_000_000_000,
        officeEnabled: editor,
        previewEnabled: false,
      }),
    ),
    ensureDriveFolders: vi.fn((parentId: string, paths: readonly string[]) =>
      Promise.resolve(Object.fromEntries(paths.map((p) => [p, add('folder', parentId, p).nodeId]))),
    ),
    startDriveUpload: vi.fn((input: { parentId: string; name: string; sizeBytes: number }) => {
      const uploadId = newId();
      pending.set(uploadId, input);
      return Promise.resolve({ uploadId, expiresAt: NOW });
    }),
    issueDriveArchive: vi.fn<ApiClient['issueDriveArchive']>(() =>
      Promise.resolve({
        url: '/api/v1/drive/archives/t.abc',
        expiresAt: NOW,
        skipped: [],
        skippedCount: 0,
      }),
    ),
    startDriveExtraction: vi.fn<ApiClient['startDriveExtraction']>((nodeId) =>
      Promise.resolve().then(() =>
        startJob({
          sourceId: nodeId,
          sourceName: get(nodeId).name,
          name: get(nodeId).name.replace(/\.zip$/i, ''),
        }),
      ),
    ),
    startDriveCompression: vi.fn<ApiClient['startDriveCompression']>(({ nodeIds }) =>
      Promise.resolve().then(() =>
        startJob({ kind: 'compress', name: `${get(nodeIds[0] ?? '').name}.zip` }),
      ),
    ),
    startDriveProtection: vi.fn<ApiClient['startDriveProtection']>(({ nodeId, name }) =>
      Promise.resolve().then(() =>
        startJob({ kind: 'protect', sourceId: nodeId, sourceName: get(nodeId).name, name }),
      ),
    ),
    startDriveUnprotection: vi.fn<ApiClient['startDriveUnprotection']>(({ nodeId, name }) =>
      Promise.resolve().then(() =>
        startJob({ kind: 'unprotect', sourceId: nodeId, sourceName: get(nodeId).name, name }),
      ),
    ),
    listDriveArchiveJobs: vi.fn(() => Promise.resolve(jobs.map((j) => ({ ...j })))),
    cancelDriveArchiveJob: vi.fn((jobId: string) => {
      const job = jobs.find((j) => j.jobId === jobId);
      if (job === undefined) return Promise.reject(new ApiError(404, '/problems/not-found'));
      if (job.state === 'running') job.state = 'cancelled';
      return Promise.resolve({ ...job });
    }),
    dismissDriveArchiveJob: vi.fn((jobId: string) => {
      const i = jobs.findIndex((j) => j.jobId === jobId);
      if (i >= 0) jobs.splice(i, 1);
      return Promise.resolve();
    }),
    issueDriveDownload: vi.fn(() =>
      Promise.resolve({ url: '/api/v1/drive/downloads/t.abc', expiresAt: NOW }),
    ),
  };
  const send = vi.fn<ContentSender>((uploadId, file, onProgress) => {
    onProgress(file.size);
    const p = pending.get(uploadId);
    if (p !== undefined) add('file', p.parentId, p.name, p.sizeBytes);
    return Promise.resolve();
  });
  return { api, send, root, photos, add, addShared, shares, nodes, jobs, startJob };
}

/** Dernière annonce faite aux lecteurs d'écran. */
export const live = () => document.querySelector('[aria-live="polite"]')?.textContent ?? '';

type Fake = ReturnType<typeof fakeDrive>;

export function openDrive(
  path = '/drive',
  editor = false,
  options: { fill?: (drive: Fake) => void; preferences?: Preferences } = {},
) {
  const drive = fakeDrive(editor);
  options.fill?.(drive);
  const view = renderApp({
    path,
    api: drive.api,
    send: drive.send,
    ...(options.preferences === undefined ? {} : { preferences: options.preferences }),
  });
  return { ...drive, ...view };
}

export async function rowActions(name: string) {
  return screen.findByRole('button', { name: `Actions pour ${name}` });
}
