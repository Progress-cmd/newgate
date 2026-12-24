// Compresser, protéger et extraire dans Fichiers (D-113, D-114) : des travaux en arrière-plan, dans la mémoire de
// `core`. Rien n'apparaît avant la fin, et tout apparaît d'un coup. Un arrêt de `core` les abandonne : l'espace
// réservé et les contenus déjà écrits sont rendus par l'expiration de leurs sessions (`insertJobUploads`).
import { newId, parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import { z } from 'zod';
import {
  ArchiveTooLargeError,
  DepthLimitError,
  FileTooLargeError,
  NotFoundError,
  NothingLeftError,
  QuotaExceededError,
  ScanBlockedError,
  TooManyJobsError,
  UploadSizeMismatchError,
} from '../domain/errors.ts';
import { planExtraction, type SkipReason, UnsafeArchiveError } from '../domain/extraction.ts';
import { normalizeName, withCopySuffix } from '../domain/names.ts';
import { MAX_DEPTH } from '../domain/tree.ts';
import * as repo from '../infra/repository.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, BlobNotFoundError } from '../infra/s3/blob-storage.ts';
import * as tickets from '../infra/tickets.ts';
import * as uploads from '../infra/uploads.ts';
import type { ZipInput } from '../infra/zip.ts';
import { openZip, ZipReadError } from '../infra/zip-reader.ts';
import { compressZip } from '../infra/zip-writer.ts';
import {
  type createDriveAccess,
  discardLater,
  type DriveActor,
  type DriveDeps,
  head,
  parseActor,
} from './access.ts';
import {
  ARCHIVE_MAX_BYTES,
  ARCHIVE_MAX_ENTRIES,
  createArchiveReader,
  type Missing,
} from './archives.ts';
import { requireScanAccess } from './scan-access.ts';

/** Travaux simultanés sur l'instance ; un seul par personne. */
const MAX_RUNNING = 2;
/** Travaux d'une personne en attente ou en cours. */
export const MAX_OPEN_JOBS = 5;
/** Durée d'un travail, sous celle des sessions de ses contenus (2 h). */
const MAX_JOB_MS = 3_600_000;
/** Un travail fini reste visible ce temps, pour qui avait fermé l'appli. */
const KEEP_MS = 3_600_000;
const MAX_NAMED = 100;
/** Un compte désactivé arrête son travail au plus tard après ce nombre de fichiers. */
const CHECK_EVERY = 50;
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 256;

export type ArchiveJobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
export type ArchiveJobError =
  | 'not-found'
  | 'broken-archive'
  | 'unsafe-archive'
  | 'password-required'
  | 'wrong-password'
  | 'archive-too-large'
  | 'file-too-large'
  | 'quota-exceeded'
  | 'depth-limit'
  | 'nothing-left'
  | 'scan-pending'
  | 'file-infected'
  | 'file-unscannable'
  | 'timeout'
  | 'failed';

export interface ArchiveJob {
  jobId: string;
  kind: 'compress' | 'extract';
  state: ArchiveJobState;
  /** Archive à extraire ; nul pour une compression. */
  sourceId: string | null;
  sourceName: string | null;
  /** Nom de l'archive ou du dossier créé ; définitif une fois le travail fini. */
  name: string;
  /** Dossier où le résultat apparaît. */
  parentId: string;
  /** Archive ou dossier créé ; nul tant que le travail n'est pas fini. */
  resultId: string | null;
  doneBytes: number;
  totalBytes: number;
  /** Laissés de côté, 100 au plus. */
  skipped: { path: string; reason: Missing | SkipReason }[];
  skippedCount: number;
  /** Les originaux sont tous à la corbeille ; nul si ce n'était pas demandé. */
  originalsTrashed: boolean | null;
  error: ArchiveJobError | null;
  createdAt: string;
}

export interface ArchiveJobsApi {
  /**
   * Extrait une archive ZIP dans un nouveau dossier, à côté d'elle. 404 sans droit de lecture sur elle et d'écriture
   * à côté ; `ScanBlockedError` si l'antivirus ne l'a pas acceptée ; `TooManyJobsError` au-delà de `MAX_OPEN_JOBS`.
   */
  startExtraction(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    opts: { password?: string },
  ): Promise<ArchiveJob>;
  /**
   * Crée une archive ZIP de ces éléments, à côté d'eux (à la racine s'ils viennent de plusieurs dossiers), chiffrée
   * avec `password`. `trashOriginals` les met ensuite à la corbeille, si tous y sont entrés.
   */
  startCompression(
    tenantId: TenantId,
    actor: DriveActor,
    input: {
      nodeIds: readonly string[];
      password?: string;
      timeZone?: string;
      trashOriginals?: boolean;
    },
  ): Promise<ArchiveJob>;
  /** Travaux de l'acteur, du plus récent au plus ancien. */
  listArchiveJobs(tenantId: TenantId, actor: DriveActor): ArchiveJob[];
  /** Arrête un travail ; fini, le retire de la liste. `NotFoundError` s'il n'est pas à l'acteur. */
  cancelArchiveJob(tenantId: TenantId, actor: DriveActor, jobId: string): void;
  /** Arrête tous les travaux et attend que l'espace soit rendu : avant de fermer la base. */
  closeArchiveJobs(): Promise<void>;
}

const extractionSchema = z
  .object({ password: z.string().min(1).max(MAX_PASSWORD_LENGTH).optional() })
  .strict();
const compressionSchema = z
  .object({
    nodeIds: z.array(z.string()).min(1).max(ARCHIVE_MAX_ENTRIES),
    password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH).optional(),
    timeZone: z.string().max(64).optional(),
    trashOriginals: z.boolean().optional(),
  })
  .strict();

class JobTimeoutError extends Error {}

function errorOf(error: unknown): ArchiveJobError {
  if (error instanceof JobTimeoutError) return 'timeout';
  if (error instanceof ZipReadError)
    return error.reason === 'broken' ? 'broken-archive' : error.reason;
  if (error instanceof UnsafeArchiveError) return 'unsafe-archive';
  if (error instanceof ArchiveTooLargeError) return 'archive-too-large';
  if (error instanceof FileTooLargeError) return 'file-too-large';
  if (error instanceof QuotaExceededError) return 'quota-exceeded';
  if (error instanceof DepthLimitError) return 'depth-limit';
  if (error instanceof NothingLeftError) return 'nothing-left';
  if (error instanceof ScanBlockedError) return error.refusal;
  if (error instanceof NotFoundError || error instanceof BlobNotFoundError) return 'not-found';
  return 'failed';
}

interface Running {
  owner: string;
  job: ArchiveJob;
  stop: AbortController;
  run: (r: Running) => Promise<void>;
  finishedAt: number | null;
}

export function createArchiveJobs(
  deps: DriveDeps,
  access: ReturnType<typeof createDriveAccess>,
  trash: (tenantId: TenantId, actor: DriveActor, nodeId: string) => Promise<void>,
): ArchiveJobsApi {
  const { db, identity, storage } = deps;
  const { limits, authorize, mutate } = access;
  const { plan, current } = createArchiveReader(deps, access);

  const jobs: Running[] = [];
  const active = new Set<Promise<void>>();
  let closed = false;

  // --- File d'attente ---

  const isOpen = (r: Running) => r.finishedAt === null;
  const forgetOld = () => {
    for (let i = jobs.length - 1; i >= 0; i -= 1) {
      const at = jobs[i]?.finishedAt ?? null;
      if (at !== null && Date.now() - at > KEEP_MS) jobs.splice(i, 1);
    }
  };

  function next(): void {
    const running = jobs.filter((r) => r.job.state === 'running');
    if (closed || running.length >= MAX_RUNNING) return;
    const busy = new Set(running.map((r) => r.owner));
    const chosen = jobs.find((r) => r.job.state === 'queued' && !busy.has(r.owner));
    if (chosen === undefined) return;
    chosen.job.state = 'running';
    const done = execute(chosen).finally(() => {
      active.delete(done);
      next();
    });
    active.add(done);
    next();
  }

  async function execute(r: Running): Promise<void> {
    const timer = setTimeout(() => {
      r.stop.abort(new JobTimeoutError());
    }, MAX_JOB_MS);
    try {
      await r.run(r);
      r.job.state = 'done';
    } catch (error) {
      const timedOut = r.stop.signal.reason instanceof JobTimeoutError;
      if (r.stop.signal.aborted && !timedOut) r.job.state = 'cancelled';
      else {
        r.job.state = 'failed';
        r.job.error = timedOut ? 'timeout' : errorOf(error);
        if (r.job.error === 'failed') deps.onJobError?.(error);
      }
    } finally {
      clearTimeout(timer);
      r.finishedAt = Date.now();
      // Le mot de passe ne vit que dans cette fermeture.
      r.run = () => Promise.resolve();
    }
  }

  function enqueue(
    owner: string,
    about: Pick<
      ArchiveJob,
      'kind' | 'sourceId' | 'sourceName' | 'name' | 'parentId' | 'originalsTrashed'
    >,
    run: Running['run'],
  ): ArchiveJob {
    forgetOld();
    if (closed || jobs.filter((r) => r.owner === owner && isOpen(r)).length >= MAX_OPEN_JOBS) {
      throw new TooManyJobsError();
    }
    const job: ArchiveJob = {
      jobId: newId(),
      state: 'queued',
      ...about,
      resultId: null,
      doneBytes: 0,
      totalBytes: 0,
      skipped: [],
      skippedCount: 0,
      error: null,
      createdAt: new Date().toISOString(),
    };
    jobs.push({ owner, job, stop: new AbortController(), run, finishedAt: null });
    next();
    return structuredClone(job);
  }

  function skip(job: ArchiveJob, path: string, reason: Missing | SkipReason): void {
    job.skippedCount += 1;
    if (job.skipped.length < MAX_NAMED) job.skipped.push({ path, reason });
  }

  // --- Droits, espace, création ---

  async function requireActive(id: TenantId, actor: DriveActor): Promise<void> {
    if (!(await identity.isActive(id, actor.userId))) throw new NotFoundError();
  }

  /** Dossier où écrire, et sa profondeur. */
  async function target(tx: TenantDb, id: TenantId, actor: DriveActor, parentId: string) {
    const chain = await authorize(tx, id, actor, parentId, 'editor');
    const parent = head(chain);
    if (parent.kind === 'file') throw new NotFoundError();
    if (chain.length + 1 > MAX_DEPTH) throw new DepthLimitError();
    return { parent, depth: chain.length };
  }

  /** L'archive, si l'acteur peut la lire, l'extraire (antivirus) et écrire à côté. */
  async function extractable(tx: TenantDb, id: TenantId, actor: DriveActor, nodeId: string) {
    const node = head(await authorize(tx, id, actor, nodeId, 'viewer'));
    if (node.kind !== 'file' || node.parentId === null) throw new NotFoundError();
    const { depth } = await target(tx, id, actor, node.parentId);
    const blobId = await tickets.currentBlob(tx, nodeId);
    if (blobId === null) throw new NotFoundError();
    await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, actor.userId, 'extract');
    return { node, parentId: node.parentId, depth, blobId, sizeBytes: node.sizeBytes };
  }

  /** Premier nom libre dans ce dossier : `Photos`, `Photos (2)`… Le verrou de l'arbre est tenu. */
  async function untakenName(tx: TenantDb, parent: NodeRow, name: string, kind: 'folder' | 'file') {
    for (let n = 1; ; n += 1) {
      const free = normalizeName(n === 1 ? name : withCopySuffix(name, n, kind));
      if ((await repo.liveChild(tx, parent.nodeId, free.key)) === null) return free;
    }
  }

  interface Reserved {
    blobId: string;
    name: string;
    nameKey: string;
    sizeBytes: number;
  }

  /**
   * Réserve l'espace de ces contenus, les fait écrire, puis crée leurs nœuds. Au moindre échec, l'espace est rendu et
   * les contenus écrits sont effacés.
   */
  async function reserving(
    id: TenantId,
    actor: DriveActor,
    parentId: string,
    contents: readonly Reserved[],
    work: () => Promise<void>,
  ): Promise<void> {
    const { limit } = await limits(id);
    const blobIds = contents.map((c) => c.blobId);
    await db.withTenant(id, async (tx) => {
      await discardLater(tx, await uploads.releaseExpired(tx));
      await uploads.ensureUsage(tx, id);
      const total = contents.reduce((sum, c) => sum + c.sizeBytes, 0);
      if (!(await uploads.reserve(tx, total, limit))) throw new QuotaExceededError();
      await uploads.insertJobUploads(tx, id, actor.userId, parentId, contents);
    });
    try {
      await work();
    } catch (error) {
      await db.withTenant(id, async (tx) => {
        await uploads.takeJobUploads(tx, blobIds);
        await discardLater(tx, await uploads.unregistered(tx, blobIds));
      });
      throw error;
    }
  }

  /** Passe la réservation aux contenus enregistrés ; `NotFoundError` si elle a disparu (dossier effacé). */
  async function commit(
    tx: TenantDb,
    id: TenantId,
    actor: DriveActor,
    written: readonly { blobId: string; sizeBytes: number; sha256: string }[],
    origin: 'upload' | 'protected',
  ): Promise<void> {
    const taken = await uploads.takeJobUploads(
      tx,
      written.map((w) => w.blobId),
    );
    if (taken !== written.length) throw new NotFoundError();
    await uploads.insertJobBlobs(tx, id, written, { origin, userId: actor.userId });
  }

  /** Compte ce qui passe, pour l'avancement. */
  const counted = (job: ArchiveJob, body: ReadableStream<Uint8Array>) =>
    body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          job.doneBytes += chunk.length;
          controller.enqueue(chunk);
        },
      }),
    );

  // --- Extraire ---

  async function extract(
    { job, stop }: Running,
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    password: string | undefined,
  ): Promise<void> {
    const { signal } = stop;
    await requireActive(id, actor);
    const source = await db.withTenant(id, (tx) => extractable(tx, id, actor, nodeId));
    const { maxFile } = await limits(id);
    const key = blobKey(id, source.blobId);
    const zip = await openZip(
      {
        size: source.sizeBytes,
        read: async (start, length) => {
          const { body } = await storage.get(key, { start, end: start + length - 1 });
          return new Uint8Array(await new Response(body).arrayBuffer());
        },
      },
      { signal, ...(password === undefined ? {} : { password }) },
    );
    try {
      const planned = planExtraction(zip.entries, {
        maxEntries: ARCHIVE_MAX_ENTRIES,
        maxBytes: ARCHIVE_MAX_BYTES,
        maxFileBytes: maxFile,
        maxDepth: MAX_DEPTH - source.depth - 1,
      });
      for (const { path, reason } of planned.skipped) skip(job, path, reason);
      if (planned.files.length === 0 && planned.folders.length === 0) throw new NothingLeftError();
      job.totalBytes = planned.totalBytes;
      const files = planned.files.map((file) => ({ ...file, nameKey: file.key, blobId: newId() }));

      await reserving(id, actor, source.parentId, files, async () => {
        const written: { blobId: string; sizeBytes: number; sha256: string }[] = [];
        for (const [i, file] of files.entries()) {
          signal.throwIfAborted();
          if (i > 0 && i % CHECK_EVERY === 0) await requireActive(id, actor);
          const { sha256, bytes } = await storage.put(
            blobKey(id, file.blobId),
            counted(job, zip.read(file.entry)),
            file.sizeBytes,
          );
          written.push({ blobId: file.blobId, sizeBytes: bytes, sha256: sha256.toString('hex') });
        }
        signal.throwIfAborted();
        await requireActive(id, actor);
        await mutate(id, [source.parentId], async (tx) => {
          // Tout est revérifié sous le verrou : droits, corbeille, antivirus.
          await extractable(tx, id, actor, nodeId);
          const { parent } = await target(tx, id, actor, source.parentId);
          await commit(tx, id, actor, written, 'upload');
          const top = await untakenName(tx, parent, job.name, 'folder');
          const folder = await repo.insertFolder(tx, id, {
            nodeId: newId(),
            parent,
            name: top.name,
            nameKey: top.key,
          });
          const idOf = new Map(planned.folders.map((d) => [d.path, newId()]));
          const parentOf = (path: string | null) =>
            path === null ? folder.nodeId : (idOf.get(path) ?? folder.nodeId);
          await repo.insertNodes(tx, id, parent, actor.userId, [
            ...planned.folders.map((d) => ({
              nodeId: parentOf(d.path),
              parentId: parentOf(d.parent),
              name: d.name,
              nameKey: d.key,
              blobId: null,
              sizeBytes: 0,
            })),
            ...files.map((file) => ({
              nodeId: newId(),
              parentId: parentOf(file.parent),
              name: file.name,
              nameKey: file.nameKey,
              blobId: file.blobId,
              sizeBytes: file.sizeBytes,
            })),
          ]);
          job.name = folder.name;
          job.resultId = folder.nodeId;
        });
      });
    } finally {
      await zip.close();
    }
  }

  // --- Compresser, protéger ---

  async function compress(
    { job, stop }: Running,
    id: TenantId,
    actor: DriveActor,
    input: z.output<typeof compressionSchema>,
  ): Promise<void> {
    const { signal } = stop;
    await requireActive(id, actor);
    const { entries, selected } = await db.withTenant(id, (tx) =>
      plan(tx, id, actor, input.nodeIds),
    );
    const { maxFile } = await limits(id);
    const files = entries.filter((e) => e.kind === 'file');
    job.totalBytes = files.reduce((sum, e) => sum + e.sizeBytes, 0);
    // Au pire : contenus incompressibles, en-têtes, chiffrement, et chaque chemin écrit deux fois.
    const overhead = entries.reduce((sum, e) => sum + 400 + 2 * Buffer.byteLength(e.path), 1_000);
    const bound = Math.min(Math.ceil(job.totalBytes * 1.001) + overhead, maxFile);
    let included = 0;

    async function* contents(left: AbortSignal): AsyncGenerator<ZipInput> {
      let bytes = 0;
      for (const { nodeId, kind, path, updatedAt, sizeBytes } of entries) {
        if (left.aborted) return;
        if (kind === 'folder') {
          yield { path, modifiedAt: updatedAt };
          continue;
        }
        let content = await current(id, actor, nodeId, 'compress');
        if (typeof content !== 'string' && bytes + content.sizeBytes > ARCHIVE_MAX_BYTES) {
          content = 'too-large';
        }
        if (typeof content === 'string') {
          skip(job, path, content);
          job.totalBytes -= sizeBytes;
          continue;
        }
        let body;
        try {
          ({ body } = await storage.get(blobKey(id, content.blobId)));
        } catch (error) {
          if (!(error instanceof BlobNotFoundError)) throw error;
          skip(job, path, 'unreadable');
          job.totalBytes -= sizeBytes;
          continue;
        }
        included += 1;
        bytes += content.sizeBytes;
        yield { path, modifiedAt: updatedAt, body: counted(job, body), size: content.sizeBytes };
      }
    }

    const { name, key: nameKey } = normalizeName(job.name);
    const blobId = newId();
    const reserved = [{ blobId, name, nameKey, sizeBytes: bound }];
    await reserving(id, actor, job.parentId, reserved, async () => {
      const zip = compressZip(contents, {
        signal,
        ...(input.password === undefined ? {} : { password: input.password }),
        ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
      });
      let stored;
      try {
        stored = await storage.put(blobKey(id, blobId), zip, bound, { atMost: true });
      } catch (error) {
        if (error instanceof UploadSizeMismatchError) throw new FileTooLargeError(maxFile);
        throw error;
      }
      if (files.length > 0 && included === 0) throw new NothingLeftError();
      signal.throwIfAborted();
      await requireActive(id, actor);
      await mutate(id, [job.parentId], async (tx) => {
        const { parent } = await target(tx, id, actor, job.parentId);
        const content = { blobId, sizeBytes: stored.bytes, sha256: stored.sha256.toString('hex') };
        await commit(
          tx,
          id,
          actor,
          [content],
          input.password === undefined ? 'upload' : 'protected',
        );
        const free = await untakenName(tx, parent, name, 'file');
        const file = await repo.insertFile(tx, id, {
          nodeId: newId(),
          parent,
          name: free.name,
          nameKey: free.key,
          blobId,
          sizeBytes: stored.bytes,
          authorId: actor.userId,
        });
        job.name = file.name;
        job.resultId = file.nodeId;
      });
    });

    if (input.trashOriginals !== true || job.skippedCount > 0) return;
    // L'archive existe : un original ouvert ou déplacé entre-temps reste où il est, sans faire échouer le travail.
    let trashed = 0;
    for (const nodeId of selected) {
      try {
        await trash(id, actor, nodeId);
        trashed += 1;
      } catch (error) {
        if (errorOf(error) === 'failed') deps.onJobError?.(error);
      }
    }
    job.originalsTrashed = trashed === selected.length;
  }

  const ownerKey = (id: TenantId, actor: DriveActor) => `${id}:${actor.userId}`;

  return {
    async startExtraction(tenantId, actor, nodeId, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { password } = extractionSchema.parse(opts);
      const { node, parentId } = await db.withTenant(id, (tx) => extractable(tx, id, a, nodeId));
      const name = node.name.replace(/\.zip$/i, '').replace(/[. ]+$/, '');
      return enqueue(
        ownerKey(id, a),
        {
          kind: 'extract',
          sourceId: nodeId,
          sourceName: node.name,
          name: name === '' ? 'Archive' : name,
          parentId,
          originalsTrashed: null,
        },
        (r) => extract(r, id, a, nodeId, password),
      );
    },

    async startCompression(tenantId, actor, raw) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const input = compressionSchema.parse(raw);
      const about = await db.withTenant(id, async (tx) => {
        const planned = await plan(tx, id, a, input.nodeIds);
        const parentId = planned.parentId ?? (await repo.rootOfOwner(tx, a.userId))?.nodeId;
        if (parentId === undefined) throw new NotFoundError();
        await target(tx, id, a, parentId);
        return { name: planned.name, parentId };
      });
      return enqueue(
        ownerKey(id, a),
        {
          kind: 'compress',
          sourceId: null,
          sourceName: null,
          ...about,
          originalsTrashed: input.trashOriginals === true ? false : null,
        },
        (r) => compress(r, id, a, input),
      );
    },

    listArchiveJobs(tenantId, actor) {
      const owner = ownerKey(parseTenantId(tenantId), parseActor(actor));
      forgetOld();
      return jobs
        .filter((r) => r.owner === owner)
        .map((r) => structuredClone(r.job))
        .reverse();
    },

    cancelArchiveJob(tenantId, actor, jobId) {
      const owner = ownerKey(parseTenantId(tenantId), parseActor(actor));
      const found = jobs.find((r) => r.owner === owner && r.job.jobId === jobId);
      if (found === undefined) throw new NotFoundError();
      if (isOpen(found)) stopJob(found);
      else jobs.splice(jobs.indexOf(found), 1);
    },

    async closeArchiveJobs() {
      closed = true;
      for (const r of jobs) stopJob(r);
      await Promise.all(active);
    },
  };

  function stopJob(r: Running): void {
    if (r.finishedAt !== null) return;
    if (r.job.state === 'queued') {
      r.job.state = 'cancelled';
      r.finishedAt = Date.now();
      r.run = () => Promise.resolve();
    }
    r.stop.abort();
  }
}
