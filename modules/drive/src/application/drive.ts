import { newId, parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import { createHash, randomBytes } from 'node:crypto';
import { contentDisposition } from '@newgate/platform/http';
import { z } from 'zod';
import {
  DepthLimitError,
  FileInUseError,
  FileTooLargeError,
  MoveCycleError,
  NameTakenError,
  NotFoundError,
  QuotaExceededError,
  TooManyUploadsError,
  UploadNotPendingError,
} from '../domain/errors.ts';
import { normalizeName, withCopySuffix } from '../domain/names.ts';
import { parseRange } from '../domain/range.ts';
import type { BlobOrigin } from '../domain/scan.ts';
import { canMove, MAX_DEPTH } from '../domain/tree.ts';
import * as editing from '../infra/edit-sessions.ts';
import * as repo from '../infra/repository.ts';
import type { NodeKind, NodeRow } from '../infra/repository.ts';
import { blobKey } from '../infra/s3/blob-storage.ts';
import * as tickets from '../infra/tickets.ts';
import * as uploads from '../infra/uploads.ts';
import * as versions from '../infra/versions.ts';
import {
  createDriveAccess,
  discardLater,
  type DriveActor,
  type DriveDeps,
  head,
  parseActor,
  tenantOfSecret,
  uuid,
} from './access.ts';

export interface DriveNode {
  nodeId: string;
  kind: NodeKind;
  parentId: string | null;
  name: string;
  sizeBytes: number;
  createdAt: string;
  updatedAt: string;
  trashedAt: string | null;
}

export interface DriveNodeWithPath extends DriveNode {
  /** Ancêtres, de la racine au parent. */
  path: { nodeId: string; name: string }[];
}

export interface DriveVersion {
  /** null : le contenu courant. */
  versionId: string | null;
  sizeBytes: number;
  authorId: string;
  /** Date à laquelle ce contenu est devenu courant. */
  at: string;
}

export interface DrivePage {
  items: DriveNode[];
  next: string | null;
}

export interface DriveApi {
  /** Racine de l'utilisateur, créée avec sa relation `owner` à la première demande. */
  getRoot(tenantId: TenantId, actor: DriveActor): Promise<DriveNode>;
  getNode(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveNodeWithPath>;
  listChildren(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    opts: { cursor?: string; limit: number },
  ): Promise<DrivePage>;
  createFolder(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    name: string,
  ): Promise<DriveNode>;
  /**
   * Crée les dossiers manquants de chaque chemin relatif (`a/b/c`) et rend leur identifiant, par
   * chemin. Idempotent : sert à la reprise d'un téléversement de dossier (D-42).
   */
  ensureFolders(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    paths: string[],
  ): Promise<Record<string, string>>;
  updateNode(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    patch: { name?: string; parentId?: string },
  ): Promise<DriveNode>;
  /** Refusé (FileInUseError) tant qu'un fichier du sous-arbre est ouvert dans l'éditeur. */
  trash(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<void>;
  listTrash(
    tenantId: TenantId,
    actor: DriveActor,
    opts: { cursor?: string; limit: number },
  ): Promise<DrivePage>;
  /** Au parent d'origine s'il est vivant et modifiable, sinon à la racine ; nom suffixé si pris. */
  restore(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveNode>;
  /**
   * Supprime définitivement la corbeille de l'acteur (éléments et descendants), rend le quota et
   * publie les contenus à effacer de S3, dans une même transaction (D-48).
   */
  emptyTrash(tenantId: TenantId, actor: DriveActor): Promise<{ deleted: number }>;
  /**
   * Ouvre une session de téléversement : nom, taille et quota vérifiés, espace réservé (D-42, D-45).
   * Le contenu suit par receiveUpload.
   */
  startUpload(
    tenantId: TenantId,
    actor: DriveActor,
    input: { parentId: string; name: string; sizeBytes: number },
  ): Promise<{ uploadId: string; expiresAt: string }>;
  /**
   * Reçoit le contenu en flux, hors transaction, puis crée le fichier. Un contenu d'une autre taille
   * que celle annoncée ne laisse rien derrière lui (UploadSizeMismatchError).
   */
  receiveUpload(
    tenantId: TenantId,
    actor: DriveActor,
    uploadId: string,
    body: ReadableStream<Uint8Array>,
  ): Promise<DriveNode>;
  cancelUpload(tenantId: TenantId, actor: DriveActor, uploadId: string): Promise<void>;
  getUsage(tenantId: TenantId): Promise<DriveUsage>;
  /** Contenu courant d'un fichier (versionId null), puis ses versions, la plus récente d'abord. */
  listVersions(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveVersion[]>;
  /**
   * Remet une version comme contenu courant ; le contenu remplacé devient à son tour une version
   * (D-87). Sans effet sur le contenu si cette version est déjà la courante. Refusé (FileInUseError)
   * si le fichier est ouvert dans l'éditeur ; sinon, ses jetons d'édition sont supprimés.
   */
  restoreVersion(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    versionId: string,
  ): Promise<DriveNode>;
  /**
   * Ticket de téléchargement d'un fichier lisible par l'acteur, ou d'une de ses versions, valable
   * 5 minutes (D-46).
   */
  issueDownload(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    versionId?: string,
  ): Promise<{ url: string; expiresAt: string }>;
  /**
   * Retrait d'un ticket, sans jeton (route publique) : compte, fichier et droit revérifiés. null si
   * le ticket est inconnu, expiré, épuisé ou ne donne plus accès (404 identique).
   */
  openDownload(
    ticket: string,
    opts: { range?: string; ifRange?: string },
  ): Promise<DownloadResponse | null>;
}

export interface DownloadResponse {
  status: 200 | 206 | 416;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
}

/** Durée de validité d'un ticket (D-46). */
export const TICKET_TTL_SECONDS = 300;
/** Requêtes au plus par ticket : un ticket n'est pas un lien public (docs/securite/drive.md, D2). */
export const MAX_TICKET_USES = 32;

/**
 * En-têtes de toute réponse de la route de téléchargement, 404 compris : le contenu n'est jamais
 * interprété dans l'origine de l'interface (D-46, docs/securite/drive.md).
 */
export const DOWNLOAD_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/octet-stream',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'cache-control': 'private, no-store',
};

const ticketHash = (ticket: string): Buffer => createHash('sha256').update(ticket).digest();

export interface DriveUsage {
  usedBytes: number;
  reservedBytes: number;
  limitBytes: number;
  /** Taille maximale d'un fichier : min(droit d'usage, plafond de déploiement) (D-47). */
  maxFileBytes: number;
}

/** Sessions ouvertes au plus par utilisateur (docs/securite/drive.md, D3). */
export const MAX_OPEN_UPLOADS = 100;

const pageSchema = z
  .object({ cursor: z.string().max(1024).optional(), limit: z.number().int().min(1).max(200) })
  .strict();
const pathsSchema = z.array(z.string().min(1).max(8192)).min(1).max(500);
const patchSchema = z
  .object({ name: z.string().optional(), parentId: z.string().optional() })
  .strict()
  .refine((p) => p.name !== undefined || p.parentId !== undefined, {
    error: 'rien à modifier',
  });
const childCursor = z.tuple([z.boolean(), z.string(), z.uuid()]);
const trashCursor = z.tuple([z.iso.datetime(), z.uuid()]);

/** Essais de suffixe `(n)` à la restauration, au-delà : name-taken (docs/securite/drive.md). */
const MAX_COPY_SUFFIX = 1000;

const encodeCursor = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

function decodeCursor<T>(schema: z.ZodType<T>, cursor: string | undefined): T | null {
  if (cursor === undefined) return null;
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    value = undefined;
  }
  return schema.parse(value);
}

const toNode = (r: NodeRow): DriveNode => ({
  nodeId: r.nodeId,
  kind: r.kind,
  parentId: r.parentId,
  name: r.name,
  sizeBytes: r.sizeBytes,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  trashedAt: r.trashedAt === null ? null : r.trashedAt.toISOString(),
});

const startSchema = z
  .object({
    parentId: z.string(),
    name: z.string(),
    sizeBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  })
  .strict();

export function createDriveModule(deps: DriveDeps): DriveApi {
  return createDriveFiles(deps, 'upload');
}

/**
 * Les fichiers du drive, dont les contenus reçus portent cette origine (D-90) : `upload` pour un téléversement ;
 * `template` pour le document vierge tiré d'un modèle du dépôt (application Office). Non publié par l'index : une
 * origine ne se choisit pas depuis une route.
 */
export function createDriveFiles(deps: DriveDeps, origin: BlobOrigin): DriveApi {
  const { db, authz, identity, storage } = deps;
  const { limits, abandon, may, authorize, mutate } = createDriveAccess(deps);

  /** Contenu d'une version de ce fichier, sinon 404. */
  async function versionOf(tx: TenantDb, node: NodeRow, versionId: string) {
    const content = uuid.safeParse(versionId).success
      ? await versions.versionContent(tx, node.nodeId, versionId)
      : null;
    if (content === null) throw new NotFoundError();
    return content;
  }

  async function freeChild(
    tx: TenantDb,
    parentId: string,
    nameKey: string,
    self?: string,
  ): Promise<void> {
    const taken = await repo.liveChild(tx, parentId, nameKey);
    if (taken !== null && taken.nodeId !== self) throw new NameTakenError();
  }

  async function getRoot(tenantId: TenantId, actor: DriveActor): Promise<DriveNode> {
    const id = parseTenantId(tenantId);
    const { userId } = parseActor(actor);
    const root = await db.withTenant(id, async (tx) => {
      const existing = await repo.rootOfOwner(tx, userId);
      if (existing !== null) return existing;
      await repo.insertRoot(tx, id, newId(), userId);
      const created = await repo.rootOfOwner(tx, userId);
      if (created === null) throw new Error('racine introuvable après sa création');
      return created;
    });
    // Pas de transaction commune avec authz : la relation est (re)écrite si elle manque, d'après
    // le propriétaire enregistré de la racine, jamais d'après une donnée reçue.
    const owner = { type: 'user', id: root.ownerId };
    const object = { type: 'drive_node', id: root.nodeId };
    if (!(await authz.check(id, { subject: owner, permission: 'owner', object }))) {
      await authz.writeRelations(id, [{ object, relation: 'owner', subject: owner }]);
    }
    return toNode(root);
  }

  return {
    getRoot,

    async getNode(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'viewer');
        const path = c
          .slice(1)
          .reverse()
          .map((n) => ({ nodeId: n.nodeId, name: n.name }));
        return { ...toNode(head(c)), path };
      });
    },

    async listChildren(tenantId, actor, parentId, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { cursor, limit } = pageSchema.parse(opts);
      const after = decodeCursor(childCursor, cursor);
      return db.withTenant(id, async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'viewer');
        if (head(c).kind === 'file') throw new NotFoundError();
        const rows = await repo.children(tx, parentId, after, limit + 1);
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        const next =
          rows.length > limit && last !== undefined
            ? encodeCursor([last.kind === 'file', last.nameKey, last.nodeId])
            : null;
        return { items: items.map(toNode), next };
      });
    },

    async createFolder(tenantId, actor, parentId, rawName) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { name, key } = normalizeName(rawName);
      return mutate(id, [parentId], async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'editor');
        const parent = head(c);
        if (parent.kind === 'file') throw new NotFoundError();
        if (c.length + 1 > MAX_DEPTH) throw new DepthLimitError();
        await freeChild(tx, parent.nodeId, key);
        return toNode(
          await repo.insertFolder(tx, id, { nodeId: newId(), parent, name, nameKey: key }),
        );
      });
    },

    async ensureFolders(tenantId, actor, parentId, rawPaths) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const paths = pathsSchema.parse(rawPaths);
      const parsed = paths.map((p) => ({ path: p, segments: p.split('/').map(normalizeName) }));
      return mutate(id, [parentId], async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'editor');
        const base = head(c);
        if (base.kind === 'file') throw new NotFoundError();
        const known = new Map<string, NodeRow>();
        const result: Record<string, string> = {};
        for (const { path, segments } of parsed) {
          if (c.length + segments.length > MAX_DEPTH) throw new DepthLimitError();
          let parent = base;
          for (const { name, key } of segments) {
            const slot = `${parent.nodeId}/${key}`;
            let child = known.get(slot) ?? (await repo.liveChild(tx, parent.nodeId, key));
            if (child === null) {
              child = await repo.insertFolder(tx, id, {
                nodeId: newId(),
                parent,
                name,
                nameKey: key,
              });
            } else if (child.kind !== 'folder') {
              throw new NameTakenError();
            }
            known.set(slot, child);
            parent = child;
          }
          result[path] = parent.nodeId;
        }
        return result;
      });
    },

    async updateNode(tenantId, actor, nodeId, rawPatch) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const patch = patchSchema.parse(rawPatch);
      const next = patch.name === undefined ? null : normalizeName(patch.name);
      const targets = patch.parentId === undefined ? [nodeId] : [nodeId, patch.parentId];
      return mutate(id, targets, async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'editor');
        const node = head(c);
        if (node.kind === 'root') throw new NotFoundError();
        let parent = c[1];
        if (parent === undefined) throw new NotFoundError();
        if (patch.parentId !== undefined && patch.parentId !== node.parentId) {
          const t = await authorize(tx, id, a, patch.parentId, 'editor');
          const target = head(t);
          if (target.kind === 'file') throw new NotFoundError();
          const check = canMove({
            nodeId: node.nodeId,
            targetAncestors: t.map((n) => n.nodeId),
            targetDepth: t.length,
            subtreeHeight: await repo.subtreeHeight(tx, node.nodeId),
          });
          if (!check.ok)
            throw check.reason === 'cycle' ? new MoveCycleError() : new DepthLimitError();
          parent = target;
        }
        const name = next?.name ?? node.name;
        const nameKey = next?.key ?? node.nameKey;
        await freeChild(tx, parent.nodeId, nameKey, node.nodeId);
        return toNode(await repo.placeNode(tx, node.nodeId, { parent, name, nameKey }));
      });
    },

    async trash(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      await mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'editor'));
        if (node.kind === 'root') throw new NotFoundError();
        // Vaut aussi pour un descendant que l'acteur ne verrait pas : seul le refus est dit.
        if (await editing.subtreeInUse(tx, node.nodeId)) throw new FileInUseError();
        await repo.markTrashed(tx, node.nodeId);
      });
    },

    async listTrash(tenantId, actor, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { cursor, limit } = pageSchema.parse(opts);
      const after = decodeCursor(trashCursor, cursor);
      const root = await getRoot(id, a);
      return db.withTenant(id, async (tx) => {
        const rows = await repo.trashed(tx, root.nodeId, after, limit + 1);
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        const next =
          rows.length > limit && last?.trashedAt != null
            ? encodeCursor([last.trashedAt.toISOString(), last.nodeId])
            : null;
        return { items: items.map(toNode), next };
      });
    },

    async restore(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return mutate(id, [nodeId], async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'editor', { trashed: true });
        const node = head(c);
        if (node.trashedAt === null) throw new NotFoundError();
        const above = c.slice(1);
        const root = c.at(-1);
        if (root === undefined) throw new NotFoundError();
        const parentAlive = above.every((n) => n.trashedAt === null);
        const parent =
          parentAlive && above.length > 0 && (await may(id, a, 'editor', above))
            ? head(above)
            : root;
        for (let n = 1; n <= MAX_COPY_SUFFIX; n++) {
          const candidate = n === 1 ? node.name : withCopySuffix(node.name, n, kindOf(node));
          const { name, key } = normalizeName(candidate);
          if ((await repo.liveChild(tx, parent.nodeId, key)) === null) {
            return toNode(await repo.placeNode(tx, node.nodeId, { parent, name, nameKey: key }));
          }
        }
        throw new NameTakenError();
      });
    },

    async emptyTrash(tenantId, actor) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const root = await getRoot(id, a);
      return mutate(id, [root.nodeId], async (tx) => {
        await authorize(tx, id, a, root.nodeId, 'editor');
        const purged = await repo.purgeTrash(tx, root.nodeId);
        // Sessions qui visaient un dossier effacé : réservation rendue, contenu éventuel effacé.
        const sessions = purged.sessions;
        if (sessions.reservedBytes > 0) await uploads.release(tx, sessions.reservedBytes);
        await uploads.forget(tx, purged.usedBytes);
        await discardLater(tx, [...purged.blobIds, ...sessions.blobIds]);
        return { deleted: purged.deleted };
      });
    },

    async startUpload(tenantId, actor, input) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { parentId, name: rawName, sizeBytes } = startSchema.parse(input);
      const { name, key } = normalizeName(rawName);
      const { limit, maxFile } = await limits(id);
      if (sizeBytes > maxFile) throw new FileTooLargeError(maxFile);
      return mutate(id, [parentId], async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'editor');
        const parent = head(c);
        if (parent.kind === 'file') throw new NotFoundError();
        // Un fichier sous le niveau 64 serait ensuite introuvable (chaîne trop longue).
        if (c.length + 1 > MAX_DEPTH) throw new DepthLimitError();
        await freeChild(tx, parent.nodeId, key);
        await discardLater(tx, await uploads.releaseExpired(tx));
        if ((await uploads.openSessions(tx, a.userId)) >= MAX_OPEN_UPLOADS) {
          throw new TooManyUploadsError();
        }
        await uploads.ensureUsage(tx, id);
        if (!(await uploads.reserve(tx, sizeBytes, limit))) throw new QuotaExceededError();
        const row = await uploads.insertUpload(tx, id, {
          uploadId: newId(),
          userId: a.userId,
          parentId: parent.nodeId,
          name,
          nameKey: key,
          sizeBytes,
          blobId: newId(),
        });
        return { uploadId: row.uploadId, expiresAt: row.expiresAt.toISOString() };
      });
    },

    async receiveUpload(tenantId, actor, uploadId, body) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      if (!uuid.safeParse(uploadId).success) throw new NotFoundError();
      // 1. Réclamer la session (une seule fois), dans une transaction courte.
      const session = await db.withTenant(id, async (tx) => {
        const claimed = await uploads.claimUpload(tx, uploadId, a.userId);
        if (claimed !== null) return claimed;
        if ((await uploads.findUpload(tx, uploadId, a.userId)) === null) throw new NotFoundError();
        throw new UploadNotPendingError();
      });
      // 2. Transférer, hors transaction (D-42).
      let stored: { sha256: Buffer; bytes: number };
      try {
        stored = await storage.put(blobKey(id, session.blobId), body, session.sizeBytes);
      } catch (error) {
        await abandon(id, uploadId, session.blobId);
        throw error;
      }
      // 3. Finaliser : contenu, fichier et quota dans une même transaction.
      try {
        return await mutate(id, [session.parentId], async (tx) => {
          const row = await uploads.deleteUpload(tx, uploadId);
          if (row === null) throw new NotFoundError();
          const parent = head(await authorize(tx, id, a, session.parentId, 'editor'));
          await freeChild(tx, parent.nodeId, session.nameKey);
          await uploads.insertBlob(tx, id, {
            blobId: session.blobId,
            sizeBytes: stored.bytes,
            sha256: stored.sha256,
            origin,
            createdBy: a.userId,
          });
          await uploads.release(tx, session.sizeBytes, true);
          const node = await repo.insertFile(tx, id, {
            nodeId: newId(),
            parent,
            name: session.name,
            nameKey: session.nameKey,
            blobId: session.blobId,
            sizeBytes: stored.bytes,
            authorId: a.userId,
          });
          return toNode(node);
        });
      } catch (error) {
        await abandon(id, uploadId, session.blobId);
        throw error;
      }
    },

    async cancelUpload(tenantId, actor, uploadId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      if (!uuid.safeParse(uploadId).success) throw new NotFoundError();
      await db.withTenant(id, async (tx) => {
        const row = await uploads.findUpload(tx, uploadId, a.userId);
        if (row === null) throw new NotFoundError();
        if (row.status !== 'pending') throw new UploadNotPendingError();
        await uploads.deleteUpload(tx, uploadId);
        await uploads.release(tx, row.sizeBytes);
      });
    },

    async getUsage(tenantId) {
      const id = parseTenantId(tenantId);
      const { limit, maxFile } = await limits(id);
      const { used, reserved } = await db.withTenant(id, (tx) => uploads.usage(tx));
      return { usedBytes: used, reservedBytes: reserved, limitBytes: limit, maxFileBytes: maxFile };
    },

    async listVersions(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'viewer'));
        if (node.kind !== 'file') throw new NotFoundError();
        const rows = await versions.listVersions(tx, node.nodeId);
        return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
      });
    },

    async restoreVersion(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'editor'));
        const content = await versionOf(tx, node, versionId);
        if ((await editing.liveLock(tx, node.nodeId)) !== null) throw new FileInUseError();
        // Une session d'avant la restauration ne doit plus rien écrire (D-87).
        await editing.deleteTokensOf(tx, node.nodeId);
        if (content.blobId !== (await tickets.currentBlob(tx, node.nodeId))) {
          const { orphanBlobIds } = await versions.replaceContent(
            tx,
            id,
            node.nodeId,
            { ...content, authorId: a.userId },
            { archive: true },
          );
          await discardLater(tx, orphanBlobIds);
        }
        return toNode(head(await repo.chain(tx, node.nodeId)));
      });
    },

    async issueDownload(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'viewer'));
        // Le fichier d'abord, sur les deux chemins : même ordre de verrous qu'un enregistrement.
        const current = await tickets.currentBlob(tx, node.nodeId);
        const blobId =
          versionId === undefined ? current : (await versionOf(tx, node, versionId)).blobId;
        if (blobId === null) throw new NotFoundError();
        const ticket = `${id}.${randomBytes(32).toString('base64url')}`;
        const expiresAt = await tickets.insertTicket(tx, id, {
          hash: ticketHash(ticket),
          userId: a.userId,
          nodeId: node.nodeId,
          blobId,
          ttlSeconds: TICKET_TTL_SECONDS,
        });
        return { url: `/api/v1/drive/downloads/${ticket}`, expiresAt: expiresAt.toISOString() };
      });
    },

    async openDownload(ticket, opts) {
      const id = tenantOfSecret(ticket);
      if (id === null) return null;
      let found;
      try {
        found = await db.withTenant(id, async (tx) => {
          const use = await tickets.useTicket(tx, ticketHash(ticket), MAX_TICKET_USES);
          if (use === null || !(await identity.isActive(id, use.userId))) return null;
          const node = head(await authorize(tx, id, { userId: use.userId }, use.nodeId, 'viewer'));
          // Contenu remplacé depuis l'émission et absent des versions : le ticket ne vaut plus.
          const content = await tickets.fileContent(tx, node.nodeId, use.blobId);
          if (content === null) return null;
          return { name: node.name, ...content };
        });
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
      if (found === null) return null;
      const size = found.sizeBytes;
      const etag = `"${found.sha256}"`;
      let range = parseRange(opts.range, size);
      if (opts.ifRange !== undefined && opts.ifRange !== etag) range = null;
      if (range === 'unsatisfiable') {
        return {
          status: 416,
          headers: { ...DOWNLOAD_SECURITY_HEADERS, 'content-range': `bytes */${String(size)}` },
          body: null,
        };
      }
      const headers = {
        ...DOWNLOAD_SECURITY_HEADERS,
        'content-disposition': contentDisposition(found.name),
        etag,
        'accept-ranges': 'bytes',
      };
      const key = blobKey(id, found.blobId);
      if (range === null) {
        const { body } = await storage.get(key);
        return { status: 200, headers: { ...headers, 'content-length': String(size) }, body };
      }
      const { body } = await storage.get(key, range);
      return {
        status: 206,
        headers: {
          ...headers,
          'content-length': String(range.end - range.start + 1),
          'content-range': `bytes ${String(range.start)}-${String(range.end)}/${String(size)}`,
        },
        body,
      };
    },
  };
}

const kindOf = (n: NodeRow): 'folder' | 'file' => (n.kind === 'file' ? 'file' : 'folder');
