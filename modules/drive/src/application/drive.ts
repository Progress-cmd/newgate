import type { AuthzApi, Permission } from '@newgate/module-authz';
import {
  DatabaseQueryError,
  type ModuleDatabase,
  newId,
  parseTenantId,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { z } from 'zod';
import { normalizeName, withCopySuffix } from '../domain/names.ts';
import { canMove, MAX_DEPTH } from '../domain/tree.ts';
import * as repo from '../infra/repository.ts';
import type { NodeKind, NodeRow } from '../infra/repository.ts';

export const DRIVE_MODULE = 'drive';

/** Élément inexistant, d'un autre tenant, sans droit, ou masqué par la corbeille : même refus (D-43). */
export class NotFoundError extends Error {
  constructor() {
    super('Élément introuvable');
    this.name = 'NotFoundError';
  }
}

/** Un élément vivant du dossier porte déjà ce nom (casse et normalisation ignorées). */
export class NameTakenError extends Error {
  constructor() {
    super('Nom déjà pris dans ce dossier');
    this.name = 'NameTakenError';
  }
}

/** Le déplacement mettrait un dossier dans lui-même ou dans l'un de ses descendants. */
export class MoveCycleError extends Error {
  constructor() {
    super('Déplacement refusé : un dossier ne peut pas entrer dans son propre contenu');
    this.name = 'MoveCycleError';
  }
}

/** L'arborescence dépasserait MAX_DEPTH niveaux, racine comprise. */
export class DepthLimitError extends Error {
  constructor() {
    super(`Profondeur maximale atteinte (${String(MAX_DEPTH)} niveaux)`);
    this.name = 'DepthLimitError';
  }
}

/** L'utilisateur qui agit, résolu par l'appelant (identity.ensureUser). */
export interface DriveActor {
  userId: string;
}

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
  trash(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<void>;
  listTrash(
    tenantId: TenantId,
    actor: DriveActor,
    opts: { cursor?: string; limit: number },
  ): Promise<DrivePage>;
  /** Au parent d'origine s'il est vivant et modifiable, sinon à la racine ; nom suffixé si pris. */
  restore(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveNode>;
}

const uuid = z.uuid();
const actorSchema = z.object({ userId: z.uuid() }).strict();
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

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof DatabaseQueryError && error.sqlState === '23505';

const objects = (c: readonly NodeRow[]) =>
  c.map((n) => ({ type: 'drive_node', id: n.nodeId }) as const);

export function createDriveModule(deps: {
  db: ModuleDatabase;
  authz: Pick<AuthzApi, 'check' | 'checkAny' | 'writeRelations'>;
}): DriveApi {
  const { db, authz } = deps;

  function parseActor(actor: DriveActor): DriveActor {
    return actorSchema.parse(actor);
  }

  async function may(
    tenantId: TenantId,
    actor: DriveActor,
    permission: Permission,
    c: readonly NodeRow[],
  ): Promise<boolean> {
    return authz.checkAny(tenantId, {
      subject: { type: 'user', id: actor.userId },
      permission,
      objects: objects(c),
    });
  }

  /**
   * Chaîne du nœud (lui, puis ses ancêtres jusqu'à la racine), si l'acteur y a la permission.
   * Chaîne corrompue (trop longue, sans racine), masquée par la corbeille ou sans droit : 404.
   */
  async function authorize(
    tx: TenantDb,
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    permission: Permission,
    opts: { trashed?: boolean } = {},
  ): Promise<NodeRow[]> {
    if (!uuid.safeParse(nodeId).success) throw new NotFoundError();
    const c = await repo.chain(tx, nodeId);
    if (c.length === 0 || c.length > MAX_DEPTH || c.at(-1)?.kind !== 'root') {
      throw new NotFoundError();
    }
    if (opts.trashed !== true && c.some((n) => n.trashedAt !== null)) throw new NotFoundError();
    if (!(await may(tenantId, actor, permission, c))) throw new NotFoundError();
    return c;
  }

  /** Transaction de mutation : verrou des arbres concernés, puis fn (D-44). */
  async function mutate<R>(
    tenantId: TenantId,
    nodeIds: readonly string[],
    fn: (tx: TenantDb) => Promise<R>,
  ): Promise<R> {
    const ids = nodeIds.filter((id) => uuid.safeParse(id).success);
    try {
      return await db.withTenant(tenantId, async (tx) => {
        let locked: string[] = [];
        // Une racine peut changer pendant l'attente du verrou (déplacement entre arbres) : on relit.
        for (;;) {
          const roots = await repo.rootIdsOf(tx, ids);
          const missing = roots.filter((r) => !locked.includes(r));
          if (missing.length === 0) break;
          await repo.lockRoots(tx, missing);
          locked = [...locked, ...missing];
        }
        return fn(tx);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new NameTakenError();
      throw error;
    }
  }

  const head = (c: readonly NodeRow[]): NodeRow => {
    const n = c[0];
    if (n === undefined) throw new NotFoundError();
    return n;
  };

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
  };
}

const kindOf = (n: NodeRow): 'folder' | 'file' => (n.kind === 'file' ? 'file' : 'folder');
