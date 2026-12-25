// Compresser, protéger, extraire et copier dans Fichiers (D-113 à D-115, D-124) : des travaux en arrière-plan, dans
// la mémoire de `core`. Rien n'apparaît avant la fin, et tout apparaît d'un coup. Un arrêt de `core` les abandonne : l'espace
// réservé et les contenus déjà écrits sont rendus par l'expiration de leurs sessions (`insertJobUploads`).
import { newId, parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import { z } from 'zod';
import {
  ArchiveTooLargeError,
  ContentChangedError,
  DailyVolumeError,
  DepthLimitError,
  FileTooLargeError,
  NotFoundError,
  NothingLeftError,
  NotProtectableError,
  QuotaExceededError,
  ScanBlockedError,
  TooManyJobsError,
  TooManyNodesError,
  UploadSizeMismatchError,
} from '../domain/errors.ts';
import { planExtraction, type SkipReason, UnsafeArchiveError } from '../domain/extraction.ts';
import { InvalidNameError, normalizeName, withCopySuffix } from '../domain/names.ts';
import { extensionOf } from '../domain/office.ts';
import {
  MAX_DOCUMENT_PASSWORD_BYTES,
  MAX_LOCKED_BYTES,
  MAX_PROTECTABLE_BYTES,
  protectableKind,
} from '../domain/protection.ts';
import { scanAccess } from '../domain/scan.ts';
import { MAX_DEPTH } from '../domain/tree.ts';
import { currentContents, subtrees } from '../infra/archives.ts';
import {
  type CipherFailure,
  type CipherOrder,
  DocumentCipherError,
} from '../infra/cipher-order.ts';
import { runCipher } from '../infra/document-cipher.ts';
import * as repo from '../infra/repository.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, BlobNotFoundError } from '../infra/s3/blob-storage.ts';
import * as scans from '../infra/scans.ts';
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
  type Limits,
  parseActor,
} from './access.ts';
import {
  ARCHIVE_MAX_BYTES,
  ARCHIVE_MAX_ENTRIES,
  createArchiveReader,
  type Missing,
} from './archives.ts';
import { isDepositor, requireScanAccess } from './scan-access.ts';

/** Travaux simultanés sur l'instance ; un seul par personne. */
const MAX_RUNNING = 2;
/** Travaux d'une personne en attente ou en cours. */
export const MAX_OPEN_JOBS = 5;
/** Durée d'un travail, sous celle des sessions de ses contenus (2 h). */
const MAX_JOB_MS = 3_600_000;
/** Un travail fini reste visible ce temps, pour qui avait fermé l'appli. */
const KEEP_MS = 3_600_000;
/** Travaux finis gardés par personne : ils tiennent en mémoire. */
const MAX_FINISHED = 10;
const MAX_NAMED = 100;
/** Fin d'un chemin laissé de côté, montrée et gardée ; le format permet 65 535 octets. */
const MAX_SHOWN_PATH = 300;
/** Effacements simultanés après un échec. */
const ERASING = 8;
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
  | 'daily-upload-limit'
  | 'too-many-items'
  | 'depth-limit'
  | 'nothing-left'
  | 'scan-pending'
  | 'file-infected'
  | 'file-unscannable'
  | 'changed'
  | CipherFailure
  | 'timeout'
  | 'failed';

export interface ArchiveJob {
  jobId: string;
  kind: 'compress' | 'extract' | 'copy' | CipherOrder['action'];
  state: ArchiveJobState;
  /** Archive à extraire, élément à copier, ou document dont le mot de passe change ; nul pour une compression. */
  sourceId: string | null;
  sourceName: string | null;
  /** Nom de l'archive, du dossier, de la copie ou du document créé ; définitif une fois le travail fini. */
  name: string;
  /** Dossier où le résultat apparaît. */
  parentId: string;
  /** Archive, dossier, copie ou document créé ; nul tant que le travail n'est pas fini. */
  resultId: string | null;
  doneBytes: number;
  totalBytes: number;
  /** Laissés de côté, 100 au plus ; un long chemin n'est donné que par sa fin. */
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
  /**
   * Crée à côté de ce PDF ou document Office une copie qui demande `password` à l'ouverture (D-115), nommée `name`,
   * de même extension. 404 et refus de l'antivirus comme pour une archive ; `NotProtectableError` pour un autre format,
   * `FileTooLargeError` au-delà de `MAX_PROTECTABLE_BYTES`. `trashOriginal` met ensuite l'original à la corbeille.
   */
  startProtection(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    input: { password: string; name: string; trashOriginal?: boolean },
  ): Promise<ArchiveJob>;
  /** L'inverse : une copie sans mot de passe, analysée comme tout envoi. Mêmes refus. */
  startUnprotection(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    input: { password: string; name: string },
  ): Promise<ArchiveJob>;
  /**
   * Copie cet élément, et tout ce qu'un dossier contient, à la racine de l'acteur : la copie est à lui, et reste après
   * un retrait d'accès (D-124). Comme pour une archive, seuls les contenus sains y entrent, et chacun est analysé de
   * nouveau. 404 sans droit de lecture ; `ScanBlockedError` pour un fichier que l'antivirus n'a pas accepté.
   */
  startCopy(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<ArchiveJob>;
  /** Travaux de l'acteur, du plus récent au plus ancien. */
  listArchiveJobs(tenantId: TenantId, actor: DriveActor): ArchiveJob[];
  /**
   * Arrête un travail, et dit où il en est : il a pu finir entre-temps, et reste alors ce qu'il est.
   * `NotFoundError` s'il n'est pas à l'acteur.
   */
  cancelArchiveJob(tenantId: TenantId, actor: DriveActor, jobId: string): ArchiveJob;
  /** Retire un travail fini de la liste ; en cours, l'arrête. `NotFoundError` s'il n'est pas à l'acteur. */
  dismissArchiveJob(tenantId: TenantId, actor: DriveActor, jobId: string): void;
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

/** Un PDF ignorerait la suite sans le dire. */
export const fitsDocument = (password: string) =>
  Buffer.byteLength(password.normalize('NFC')) <= MAX_DOCUMENT_PASSWORD_BYTES;
/** Aucun clavier ne tape un saut de ligne dans un mot de passe, et `qpdf` en lirait la suite comme une option. */
export const typable = (password: string) => !/\p{Cc}/u.test(password);
const protectionSchema = z
  .object({
    password: z.string().min(MIN_PASSWORD_LENGTH).refine(fitsDocument).refine(typable),
    name: z.string(),
    trashOriginal: z.boolean().optional(),
  })
  .strict();
const unprotectionSchema = z
  .object({
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH).refine(typable),
    name: z.string(),
  })
  .strict();

class JobTimeoutError extends Error {}

function errorOf(error: unknown): ArchiveJobError {
  if (error instanceof JobTimeoutError) return 'timeout';
  if (error instanceof ZipReadError)
    return error.reason === 'broken' ? 'broken-archive' : error.reason;
  if (error instanceof DocumentCipherError) return error.reason;
  if (error instanceof UnsafeArchiveError) return 'unsafe-archive';
  if (error instanceof ArchiveTooLargeError) return 'archive-too-large';
  if (error instanceof FileTooLargeError) return 'file-too-large';
  if (error instanceof QuotaExceededError) return 'quota-exceeded';
  if (error instanceof DailyVolumeError) return 'daily-upload-limit';
  if (error instanceof TooManyNodesError) return 'too-many-items';
  if (error instanceof DepthLimitError) return 'depth-limit';
  if (error instanceof NothingLeftError) return 'nothing-left';
  if (error instanceof ContentChangedError) return 'changed';
  if (error instanceof ScanBlockedError) return error.refusal;
  if (error instanceof NotFoundError || error instanceof BlobNotFoundError) return 'not-found';
  return 'failed';
}

/** La fin d'un chemin, qui porte le nom du fichier. Recopiée : une tranche garderait tout le chemin en mémoire. */
function shownPath(path: string): string {
  if (path.length <= MAX_SHOWN_PATH) return path;
  const end = path.slice(1 - MAX_SHOWN_PATH).replace(/^[\udc00-\udfff]/, '');
  return Buffer.from(`…${end}`).toString();
}

/** Nom du dossier créé : celui de l'archive sans `.zip`, ou un nom neutre si ce qui reste est refusé. */
function folderName(archive: string): string {
  try {
    return normalizeName(archive.replace(/\.zip$/i, '').replace(/[. ]+$/, '')).name;
  } catch (error) {
    if (!(error instanceof InvalidNameError)) throw error;
    return 'Archive';
  }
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
  /** Met à la corbeille, sauf si `check` lève : appelé sous le verrou de l'arbre. */
  trash: (
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    check: (tx: TenantDb) => Promise<void>,
  ) => Promise<void>,
): ArchiveJobsApi {
  const { db, identity, storage } = deps;
  const { limits, claimSpace, countNodes, authorize, mutate } = access;
  const { plan, stillReadable, current } = createArchiveReader(deps, access);

  const jobs: Running[] = [];
  const active = new Set<Promise<void>>();
  let closed = false;

  // --- File d'attente ---

  const isOpen = (r: Running) => r.finishedAt === null;
  /** Fini : le mot de passe, qui ne vit que dans `run`, disparaît, et les plus anciens de la personne avec. */
  function finish(r: Running): void {
    r.finishedAt = Date.now();
    r.run = () => Promise.resolve();
    const finished = jobs.filter((j) => j.owner === r.owner && !isOpen(j));
    for (const old of finished.slice(0, -MAX_FINISHED)) jobs.splice(jobs.indexOf(old), 1);
  }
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
    // Un document est traité en mémoire, d'un seul tenant : un seul à la fois sur l'instance.
    const inMemory = (r: Running) => r.job.kind === 'protect' || r.job.kind === 'unprotect';
    const full = running.some(inMemory);
    const chosen = jobs.find(
      (r) => r.job.state === 'queued' && !busy.has(r.owner) && !(full && inMemory(r)),
    );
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
      finish(r);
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
    if (job.skipped.length < MAX_NAMED) {
      job.skipped.push({ path: shownPath(path), reason });
    }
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

  /** Le fichier, si l'acteur peut le lire, en faire cet usage (antivirus) et écrire à côté. */
  async function usable(
    tx: TenantDb,
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    use: 'compress' | 'extract',
  ) {
    const node = head(await authorize(tx, id, actor, nodeId, 'viewer'));
    if (node.kind !== 'file' || node.parentId === null) throw new NotFoundError();
    const { depth } = await target(tx, id, actor, node.parentId);
    const blobId = await tickets.currentBlob(tx, nodeId);
    if (blobId === null) throw new NotFoundError();
    await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, actor.userId, use);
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
   * Efface des contenus qu'aucun fichier n'a jamais eus : tout de suite, le délai de D-92 ne protégeant que ce qu'une
   * sauvegarde peut connaître. Attendre laisserait des échecs répétés remplir le disque hors quota.
   */
  async function erase(id: TenantId, blobIds: readonly string[]): Promise<void> {
    const left = [...blobIds];
    const failed: string[] = [];
    const worker = async () => {
      for (let blobId = left.pop(); blobId !== undefined; blobId = left.pop()) {
        const key = blobKey(id, blobId);
        const done = await Promise.allSettled([storage.delete(key), storage.abortUploads(key)]);
        if (done.some((d) => d.status === 'rejected')) failed.push(blobId);
      }
    };
    await Promise.all(Array.from({ length: ERASING }, worker));
    if (failed.length > 0) await db.withTenant(id, (tx) => discardLater(tx, failed));
  }

  /**
   * Réserve l'espace de ces contenus, vérifie la place de `nodes` éléments, les fait écrire, puis crée leurs nœuds. Au moindre échec, l'espace est rendu et
   * les contenus écrits sont effacés. `work` annonce chaque contenu avant de l'écrire.
   */
  async function reserving(
    id: TenantId,
    actor: DriveActor,
    parentId: string,
    contents: readonly Reserved[],
    nodes: number,
    work: (writing: (blobId: string) => void, bounds: Limits) => Promise<void>,
  ): Promise<void> {
    const bounds = await limits(id);
    const blobIds = contents.map((c) => c.blobId);
    // Sous le verrou de l'arbre : le dossier peut avoir été effacé depuis le lancement.
    await mutate(id, [parentId], async (tx) => {
      await target(tx, id, actor, parentId);
      await discardLater(tx, await uploads.releaseExpired(tx));
      const bytes = contents.reduce((sum, c) => sum + c.sizeBytes, 0);
      await claimSpace(tx, id, actor.userId, { bytes, nodes }, bounds);
      await uploads.insertJobUploads(tx, id, actor.userId, parentId, contents);
    });
    const started: string[] = [];
    try {
      await work((blobId) => started.push(blobId), bounds);
    } catch (error) {
      const orphans = await db.withTenant(id, async (tx) => {
        await uploads.takeJobUploads(tx, blobIds);
        return uploads.unregistered(tx, started);
      });
      await erase(id, orphans);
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
    const source = await db.withTenant(id, (tx) => usable(tx, id, actor, nodeId, 'extract'));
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
      const height = [...planned.folders, ...planned.files].reduce(
        (max, { path }) => Math.max(max, path.split('/').length),
        0,
      );
      const files = planned.files.map((file) => ({ ...file, nameKey: file.key, blobId: newId() }));

      // Avec le dossier qui les contient.
      const nodes = 1 + planned.folders.length + files.length;
      await reserving(id, actor, source.parentId, files, nodes, async (writing, bounds) => {
        const written: { blobId: string; sizeBytes: number; sha256: string }[] = [];
        for (const [i, file] of files.entries()) {
          signal.throwIfAborted();
          if (i > 0 && i % CHECK_EVERY === 0) await requireActive(id, actor);
          writing(file.blobId);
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
          await usable(tx, id, actor, nodeId, 'extract');
          const { parent, depth } = await target(tx, id, actor, source.parentId);
          // Le dossier a pu être déplacé plus bas depuis le début.
          if (depth + 1 + height > MAX_DEPTH) throw new DepthLimitError();
          await commit(tx, id, actor, written, 'upload');
          await countNodes(tx, id, nodes, bounds);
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
    /** Ce que l'archive contient vraiment : contenu écrit de chaque fichier, nul pour un dossier. */
    const inArchive = new Map<string, string | null>();

    async function* contents(left: AbortSignal): AsyncGenerator<ZipInput> {
      let bytes = 0;
      for (const { nodeId, kind, path, updatedAt, sizeBytes } of entries) {
        if (left.aborted) return;
        if (kind === 'folder') {
          inArchive.set(nodeId, null);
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
        inArchive.set(nodeId, content.blobId);
        bytes += content.sizeBytes;
        yield { path, modifiedAt: updatedAt, body: counted(job, body), size: content.sizeBytes };
      }
    }

    const { name, key: nameKey } = normalizeName(job.name);
    const blobId = newId();
    const reserved = [{ blobId, name, nameKey, sizeBytes: bound }];
    await reserving(id, actor, job.parentId, reserved, 1, async (writing, bounds) => {
      const zip = compressZip(contents, {
        signal,
        ...(input.password === undefined ? {} : { password: input.password }),
        ...(input.timeZone === undefined ? {} : { timeZone: input.timeZone }),
      });
      writing(blobId);
      let stored;
      try {
        stored = await storage.put(blobKey(id, blobId), zip, bound, { atMost: true });
      } catch (error) {
        if (!(error instanceof UploadSizeMismatchError)) throw error;
        // `bound` compte large : l'archive ne le dépasse que si un fichier a grossi depuis.
        throw bound < maxFile ? new ContentChangedError() : new FileTooLargeError(maxFile);
      }
      if (files.length > 0 && included === 0) throw new NothingLeftError();
      signal.throwIfAborted();
      await requireActive(id, actor);
      await mutate(id, [job.parentId], async (tx) => {
        const { parent } = await target(tx, id, actor, job.parentId);
        await stillReadable(tx, id, actor, selected);
        const content = { blobId, sizeBytes: stored.bytes, sha256: stored.sha256.toString('hex') };
        await commit(
          tx,
          id,
          actor,
          [content],
          input.password === undefined ? 'upload' : 'protected',
        );
        await countNodes(tx, id, 1, bounds);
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
    // De même s'il contient quelque chose que l'archive n'a pas.
    const unchanged = (nodeId: string) => async (tx: TenantDb) => {
      const nodes = await subtrees(tx, [nodeId], ARCHIVE_MAX_ENTRIES + 1);
      const now = await currentContents(
        tx,
        nodes.map((n) => n.nodeId),
      );
      if (now.some((n) => inArchive.get(n.nodeId) !== n.blobId)) throw new ContentChangedError();
    };
    let trashed = 0;
    for (const nodeId of selected) {
      if (signal.aborted) break;
      try {
        await trash(id, actor, nodeId, unchanged(nodeId));
        trashed += 1;
      } catch (error) {
        if (errorOf(error) === 'failed') deps.onJobError?.(error);
      }
    }
    job.originalsTrashed = trashed === selected.length;
  }

  // --- Copier ---

  async function copy(
    { job, stop }: Running,
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
  ): Promise<void> {
    const { signal } = stop;
    await requireActive(id, actor);
    const { maxFile } = await limits(id);
    const { entries, states } = await db.withTenant(id, async (tx) => {
      const { entries } = await plan(tx, id, actor, [nodeId]);
      const ids = entries.filter((e) => e.kind === 'file').map((e) => e.nodeId);
      return { entries, states: await scans.scansOfNodes(tx, ids) };
    });
    // Ce qui ne sera pas copié ne demande pas de place.
    const refusalOf = (e: (typeof entries)[number]): Missing | null => {
      const state = states.get(e.nodeId);
      if (state === undefined) return 'gone';
      const mine = isDepositor(state.depositorId, e.ownerId, actor.userId);
      const verdict = scanAccess(state.facts.scan, 'compress', mine);
      if (!verdict.ok) return verdict.refusal;
      return e.sizeBytes > maxFile ? 'too-large' : null;
    };
    const sorted = entries.flatMap((e) =>
      e.kind === 'file' ? [{ ...e, blobId: newId(), refusal: refusalOf(e) }] : [],
    );
    for (const { path, refusal } of sorted) if (refusal !== null) skip(job, path, refusal);
    const files = sorted.filter((f) => f.refusal === null);
    if (sorted.length > 0 && files.length === 0) {
      if (entries.length === 1 && sorted[0]?.refusal === 'too-large') {
        throw new FileTooLargeError(maxFile);
      }
      throw new NothingLeftError();
    }
    job.totalBytes = files.reduce((sum, f) => sum + f.sizeBytes, 0);
    const wanted = entries.length - sorted.length + files.length;

    // Aucun contrôle de profondeur : la copie part de la racine, jamais plus bas que l'original.
    await reserving(id, actor, job.parentId, files, wanted, async (writing, bounds) => {
      const written = new Map<string, { blobId: string; sizeBytes: number; sha256: string }>();
      for (const { nodeId: from, path, blobId, sizeBytes } of files) {
        signal.throwIfAborted();
        const content = await current(id, actor, from, 'compress');
        if (typeof content !== 'string' && content.sizeBytes !== sizeBytes) {
          throw new ContentChangedError();
        }
        const body =
          typeof content === 'string'
            ? content
            : await storage.get(blobKey(id, content.blobId)).then(
                (stored) => stored.body,
                (error: unknown) => {
                  if (error instanceof BlobNotFoundError) return 'unreadable' as const;
                  throw error;
                },
              );
        if (typeof body === 'string') {
          skip(job, path, body);
          job.totalBytes -= sizeBytes;
          continue;
        }
        writing(blobId);
        const stored = await storage.put(blobKey(id, blobId), counted(job, body), sizeBytes);
        written.set(from, { blobId, sizeBytes, sha256: stored.sha256.toString('hex') });
      }
      signal.throwIfAborted();
      await requireActive(id, actor);
      // Aussi le verrou de l'arbre copié : un retrait d'accès passe avant ou après, jamais pendant.
      await mutate(id, [job.parentId, nodeId], async (tx) => {
        const { parent } = await target(tx, id, actor, job.parentId);
        await stillReadable(tx, id, actor, [nodeId]);
        if (files.length > 0 && written.size === 0) throw new NothingLeftError();
        await commit(tx, id, actor, [...written.values()], 'upload');
        // La place de ce qui a été laissé de côté.
        const left = files.filter((f) => !written.has(f.nodeId));
        await uploads.takeJobUploads(
          tx,
          left.map((f) => f.blobId),
        );
        const kept = entries.filter((e) => e.kind === 'folder' || written.has(e.nodeId));
        await countNodes(tx, id, kept.length, bounds);
        const idOf = new Map(kept.map((e) => [e.nodeId, newId()]));
        const nodes = [];
        for (const e of kept) {
          const top = e.nodeId === nodeId;
          const { name, key } = top
            ? await untakenName(tx, parent, e.name, e.kind)
            : { name: e.name, key: e.nameKey };
          const copyId = idOf.get(e.nodeId);
          const parentId = top ? parent.nodeId : idOf.get(e.parentId ?? '');
          if (copyId === undefined || parentId === undefined) throw new Error('copie sans dossier');
          const content = written.get(e.nodeId);
          nodes.push({
            nodeId: copyId,
            parentId,
            name,
            nameKey: key,
            blobId: content?.blobId ?? null,
            sizeBytes: content?.sizeBytes ?? 0,
          });
          if (top) job.name = name;
        }
        await repo.insertNodes(tx, id, parent, actor.userId, nodes);
        job.resultId = idOf.get(nodeId) ?? null;
      });
    });
  }

  // --- Mot de passe d'un document ---

  type Action = CipherOrder['action'];
  /** Une protection part d'un contenu sain ; le retrait, d'un contenu que l'antivirus n'a pas pu lire. */
  const scanUse = (action: Action) => (action === 'protect' ? 'compress' : 'extract');

  /** Le document, s'il porte un mot de passe à lui et tient en mémoire. */
  async function cipherable(
    tx: TenantDb,
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    action: Action,
  ) {
    const source = await usable(tx, id, actor, nodeId, scanUse(action));
    const kind = protectableKind(source.node.name);
    if (kind === null) throw new NotProtectableError();
    const max = action === 'protect' ? MAX_PROTECTABLE_BYTES : MAX_LOCKED_BYTES;
    if (source.sizeBytes > max) throw new FileTooLargeError(max);
    return { ...source, kind };
  }

  async function changePassword(
    { job, stop }: Running,
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    {
      action,
      password,
      trashOriginal,
    }: Pick<CipherOrder, 'action' | 'password'> & {
      trashOriginal: boolean;
    },
  ): Promise<void> {
    const { signal } = stop;
    await requireActive(id, actor);
    const source = await db.withTenant(id, (tx) => cipherable(tx, id, actor, nodeId, action));
    const { maxFile } = await limits(id);
    job.totalBytes = source.sizeBytes;
    const { body } = await storage.get(blobKey(id, source.blobId));
    const original = new Uint8Array(await new Response(counted(job, body)).arrayBuffer());
    const bytes = await runCipher(
      { action, kind: source.kind, bytes: original, password },
      { signal },
    );
    if (bytes.length > maxFile) throw new FileTooLargeError(maxFile);

    const { name, key: nameKey } = normalizeName(job.name);
    const blobId = newId();
    const reserved = [{ blobId, name, nameKey, sizeBytes: bytes.length }];
    await reserving(id, actor, source.parentId, reserved, 1, async (writing, bounds) => {
      signal.throwIfAborted();
      writing(blobId);
      const { sha256 } = await storage.put(
        blobKey(id, blobId),
        new Blob([new Uint8Array(bytes)]).stream(),
        bytes.length,
      );
      signal.throwIfAborted();
      await requireActive(id, actor);
      await mutate(id, [source.parentId], async (tx) => {
        // Tout est revérifié sous le verrou : droits, corbeille, antivirus. Un original enregistré
        // entre-temps attend son analyse : le travail le dit et s'arrête là.
        await usable(tx, id, actor, nodeId, scanUse(action));
        const { parent } = await target(tx, id, actor, source.parentId);
        const content = { blobId, sizeBytes: bytes.length, sha256: sha256.toString('hex') };
        await commit(tx, id, actor, [content], action === 'protect' ? 'protected' : 'upload');
        await countNodes(tx, id, 1, bounds);
        const free = await untakenName(tx, parent, name, 'file');
        const file = await repo.insertFile(tx, id, {
          nodeId: newId(),
          parent,
          name: free.name,
          nameKey: free.key,
          blobId,
          sizeBytes: bytes.length,
          authorId: actor.userId,
        });
        job.name = file.name;
        job.resultId = file.nodeId;
      });
    });

    if (!trashOriginal || signal.aborted) return;
    try {
      await trash(id, actor, nodeId, async (tx) => {
        if ((await tickets.currentBlob(tx, nodeId)) !== source.blobId) {
          throw new ContentChangedError();
        }
      });
      job.originalsTrashed = true;
    } catch (error) {
      if (errorOf(error) === 'failed') deps.onJobError?.(error);
    }
  }

  async function startCipher(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    action: Action,
    input: { password: string; name: string; trashOriginal?: boolean | undefined },
  ): Promise<ArchiveJob> {
    const id = parseTenantId(tenantId);
    const a = parseActor(actor);
    const { name } = normalizeName(input.name);
    const { node, parentId } = await db.withTenant(id, (tx) =>
      cipherable(tx, id, a, nodeId, action),
    );
    // Une autre extension mentirait sur le format.
    if (extensionOf(name) !== extensionOf(node.name)) throw new InvalidNameError('character');
    const trashOriginal = input.trashOriginal === true;
    const { password } = input;
    return enqueue(
      ownerKey(id, a),
      {
        kind: action,
        sourceId: nodeId,
        sourceName: node.name,
        name,
        parentId,
        originalsTrashed: trashOriginal ? false : null,
      },
      (r) => changePassword(r, id, a, nodeId, { action, password, trashOriginal }),
    );
  }

  const ownerKey = (id: TenantId, actor: DriveActor) => `${id}:${actor.userId}`;

  return {
    async startExtraction(tenantId, actor, nodeId, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { password } = extractionSchema.parse(opts);
      const { node, parentId } = await db.withTenant(id, (tx) =>
        usable(tx, id, a, nodeId, 'extract'),
      );
      return enqueue(
        ownerKey(id, a),
        {
          kind: 'extract',
          sourceId: nodeId,
          sourceName: node.name,
          name: folderName(node.name),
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

    async startCopy(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const about = await db.withTenant(id, async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'viewer'));
        const root = await repo.rootOfOwner(tx, a.userId);
        if (node.kind === 'root' || root === null) throw new NotFoundError();
        if (node.kind === 'file') {
          const blobId = await tickets.currentBlob(tx, nodeId);
          if (blobId === null) throw new NotFoundError();
          await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'compress');
        }
        return { name: node.name, sourceName: node.name, parentId: root.nodeId };
      });
      return enqueue(
        ownerKey(id, a),
        { kind: 'copy', sourceId: nodeId, ...about, originalsTrashed: null },
        (r) => copy(r, id, a, nodeId),
      );
    },

    async startProtection(tenantId, actor, nodeId, input) {
      return startCipher(tenantId, actor, nodeId, 'protect', protectionSchema.parse(input));
    },

    async startUnprotection(tenantId, actor, nodeId, input) {
      return startCipher(tenantId, actor, nodeId, 'unprotect', unprotectionSchema.parse(input));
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
      const found = jobOf(tenantId, actor, jobId);
      stopJob(found);
      return structuredClone(found.job);
    },

    dismissArchiveJob(tenantId, actor, jobId) {
      const found = jobOf(tenantId, actor, jobId);
      if (isOpen(found)) stopJob(found);
      else jobs.splice(jobs.indexOf(found), 1);
    },

    async closeArchiveJobs() {
      closed = true;
      for (const r of jobs) stopJob(r);
      await Promise.all(active);
    },
  };

  function jobOf(tenantId: TenantId, actor: DriveActor, jobId: string): Running {
    const owner = ownerKey(parseTenantId(tenantId), parseActor(actor));
    const found = jobs.find((r) => r.owner === owner && r.job.jobId === jobId);
    if (found === undefined) throw new NotFoundError();
    return found;
  }

  function stopJob(r: Running): void {
    if (r.finishedAt !== null) return;
    if (r.job.state === 'queued') {
      r.job.state = 'cancelled';
      finish(r);
    }
    r.stop.abort();
  }
}
