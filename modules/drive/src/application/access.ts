// Socle commun aux cas d'usage du drive (fichiers, édition Office) : droits, transactions de mutation,
// limites et abandon d'un envoi.
import type { AuthzApi, Permission } from '@newgate/module-authz';
import type { TenancyApi } from '@newgate/module-tenancy';
import {
  DatabaseQueryError,
  InvalidTenantIdError,
  type ModuleDatabase,
  parseTenantId,
  publishEvent,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  DailyVolumeError,
  NameTakenError,
  NotFoundError,
  QuotaExceededError,
  TooManyNodesError,
} from '../domain/errors.ts';
import { dailyLimitBytes, effectiveMaxFileBytes, quotaLimitBytes } from '../domain/quota.ts';
import { MAX_DEPTH } from '../domain/tree.ts';
import { BLOBS_DISCARDED, DISCARD_BATCH, DISCARD_DELAY_SECONDS, DRIVE_MODULE } from '../events.ts';
import * as repo from '../infra/repository.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, type BlobStorage } from '../infra/s3/blob-storage.ts';
import * as uploads from '../infra/uploads.ts';

export { DRIVE_MODULE };

/** L'utilisateur qui agit, résolu par l'appelant (identity.ensureUser). */
export interface DriveActor {
  userId: string;
}

export interface DriveDeps {
  db: ModuleDatabase;
  authz: Pick<
    AuthzApi,
    | 'check'
    | 'checkAny'
    | 'writeRelations'
    | 'setPermission'
    | 'listGrants'
    | 'permissionsOn'
    | 'forgetObjects'
    | 'listObjects'
  >;
  tenancy: Pick<TenancyApi, 'getEntitlements'>;
  identity: {
    /** Statut du compte : revérifié au retrait d'un ticket. */
    isActive(tenantId: TenantId, userId: string): Promise<boolean>;
    /** Groupe de ce tenant : on ne partage qu'avec un groupe qui existe. */
    hasGroup(tenantId: TenantId, groupId: string): Promise<boolean>;
  };
  storage: BlobStorage;
  /** Plafond de déploiement d'un fichier, en octets (NEWGATE_DRIVE_MAX_UPLOAD_BYTES, D-47). */
  maxUploadBytes: number;
  /** Origine de contenu (NEWGATE_CONTENT_URL), sans barre finale ; absente : pas d'aperçu (D-94). */
  contentUrl?: string;
  /** Échec imprévu d'une compression ou d'une extraction : elle se fait hors de toute requête. */
  onJobError?: (error: unknown) => void;
}

export const uuid = z.uuid();
const actorSchema = z.object({ userId: z.uuid() }).strict();

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof DatabaseQueryError && error.sqlState === '23505';

export const DRIVE_NODE = 'drive_node';

export const objects = (c: readonly Pick<NodeRow, 'nodeId'>[]) =>
  c.map((n) => ({ type: DRIVE_NODE, id: n.nodeId }) as const);

const SECRET =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

/**
 * Tenant d'un ticket ou d'un jeton d'édition (`<tenant>.<32 octets>`) reçu sans autre preuve ; null
 * s'il est mal formé, UUID nul compris : même réponse que pour un secret inconnu.
 */
export function tenantOfSecret(secret: string): TenantId | null {
  const tenant = SECRET.exec(secret)?.[1];
  if (tenant === undefined) return null;
  try {
    return parseTenantId(tenant);
  } catch (error) {
    if (error instanceof InvalidTenantIdError) return null;
    throw error;
  }
}

/** Durée de validité d'un ticket (D-46). */
export const TICKET_TTL_SECONDS = 300;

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

/** Secret remis au client : `<tenant>.<32 octets>` ; seule son empreinte est stockée. */
export const newTicket = (tenantId: TenantId): string =>
  `${tenantId}.${randomBytes(32).toString('base64url')}`;

export const ticketHash = (ticket: string): Buffer => createHash('sha256').update(ticket).digest();

/** Publie l'effacement de ces contenus, par lots, différé de 48 h (D-48, D-92). */
export async function discardLater(tx: TenantDb, blobIds: readonly string[]): Promise<void> {
  for (let i = 0; i < blobIds.length; i += DISCARD_BATCH) {
    await publishEvent(tx, DRIVE_MODULE, {
      type: BLOBS_DISCARDED,
      payload: { blobIds: blobIds.slice(i, i + DISCARD_BATCH) },
      delaySeconds: DISCARD_DELAY_SECONDS,
    });
  }
}

export function parseActor(actor: DriveActor): DriveActor {
  return actorSchema.parse(actor);
}

export const head = (c: readonly NodeRow[]): NodeRow => {
  const n = c[0];
  if (n === undefined) throw new NotFoundError();
  return n;
};

/** Ce qu'une personne peut faire d'un élément, tel que l'interface le montre. */
export type DriveAccessLevel = 'owner' | 'editor' | 'viewer';

const LEVELS = ['viewer', 'editor', 'owner'] as const;

/** Le plus fort des deux ; `commenter`, que le drive ne partage pas, ne vaut que la lecture. */
export function strongest(
  a: Permission | null | undefined,
  b: Permission | null | undefined,
): DriveAccessLevel | null {
  const rank = (p: Permission | null | undefined) =>
    p == null ? -1 : LEVELS.indexOf(p === 'commenter' ? 'viewer' : p);
  return LEVELS[Math.max(rank(a), rank(b))] ?? null;
}

/** Ce que l'offre du tenant permet. */
export interface Limits {
  limit: number;
  maxFile: number;
  daily: number;
  maxNodes: number;
}

export function createDriveAccess(deps: DriveDeps) {
  const { db, authz, tenancy, storage, maxUploadBytes } = deps;

  async function limits(tenantId: TenantId): Promise<Limits> {
    const e = await tenancy.getEntitlements(tenantId);
    return {
      limit: quotaLimitBytes(e),
      maxFile: effectiveMaxFileBytes(e, maxUploadBytes),
      daily: dailyLimitBytes(e),
      maxNodes: e.maxNodes,
    };
  }

  /**
   * Réserve l'espace d'un contenu à écrire, dans le quota du tenant et le volume de 24 h de la personne (D-119). La
   * place des éléments à créer n'est que vérifiée, pour refuser avant le transfert : `countNodes` la prend.
   */
  async function claimSpace(
    tx: TenantDb,
    tenantId: TenantId,
    userId: string,
    want: { bytes: number; nodes: number },
    { limit, daily, maxNodes }: Limits,
  ): Promise<void> {
    await uploads.ensureUsage(tx, tenantId);
    if (!(await uploads.reserve(tx, want.bytes, limit))) throw new QuotaExceededError();
    if (want.bytes > 0 && (await uploads.sentLately(tx, userId)) + want.bytes > daily) {
      throw new DailyVolumeError();
    }
    if (want.nodes > 0 && !(await uploads.hasRoomFor(tx, want.nodes, maxNodes))) {
      throw new TooManyNodesError();
    }
  }

  /** Compte `n` éléments avant de les créer, dans la même transaction. */
  async function countNodes(
    tx: TenantDb,
    tenantId: TenantId,
    n: number,
    { maxNodes }: Limits,
  ): Promise<void> {
    if (n > 0 && !(await uploads.addNodes(tx, tenantId, n, maxNodes))) {
      throw new TooManyNodesError();
    }
  }

  /**
   * Abandonne une session réclamée : ligne supprimée, réservation rendue, contenu effacé tout de
   * suite si possible, sinon par le worker (D-48).
   */
  async function abandon(tenantId: TenantId, uploadId: string, blobId: string): Promise<void> {
    const stored = await db.withTenant(tenantId, async (tx) => {
      const row = await uploads.deleteUpload(tx, uploadId);
      if (row !== null) await uploads.release(tx, row.sizeBytes);
      return uploads.blobExists(tx, blobId);
    });
    // Jamais effacer le contenu d'un fichier enregistré.
    if (stored) return;
    const key = blobKey(tenantId, blobId);
    const erased = await Promise.allSettled([storage.delete(key), storage.abortUploads(key)]);
    if (erased.some((r) => r.status === 'rejected')) {
      await db.withTenant(tenantId, (tx) => discardLater(tx, [blobId]));
    }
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

  /**
   * Ce que l'acteur peut faire du premier nœud de cette chaîne, et jusqu'où il la voit : `top` est le rang du plus haut
   * ancêtre qui lui est ouvert. Au-dessus, rien ne doit lui être nommé ni désigné.
   */
  async function reach(tenantId: TenantId, actor: DriveActor, c: readonly NodeRow[]) {
    const held = await authz.permissionsOn(tenantId, {
      subject: { type: 'user', id: actor.userId },
      objects: objects(c),
    });
    let access: DriveAccessLevel | null = null;
    let top = -1;
    /** Rang du plus haut ancêtre où il peut écrire, -1 s'il n'y en a pas. */
    let editorTop = -1;
    for (const [i, { nodeId }] of c.entries()) {
      const permission = held.get(nodeId);
      if (permission === undefined) continue;
      top = i;
      access = strongest(access, permission);
      if (permission === 'owner' || permission === 'editor') editorTop = i;
    }
    if (access === null) throw new NotFoundError();
    return { access, top, editorTop };
  }

  /**
   * Comme `authorize`, pour renommer, déplacer, supprimer ou restaurer : il faut pouvoir écrire dans le dossier qui
   * contient l'élément. Ce qui a été partagé lui-même garde donc son nom et sa place, et un nom pris à côté de lui ne
   * se devine pas (D-122).
   */
  async function authorizeIn(
    tx: TenantDb,
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    opts: { trashed?: boolean } = {},
  ): Promise<NodeRow[]> {
    const c = await authorize(tx, tenantId, actor, nodeId, 'editor', opts);
    const above = c.slice(1);
    if (above.length === 0 || !(await may(tenantId, actor, 'editor', above))) {
      throw new NotFoundError();
    }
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

  return { limits, claimSpace, countNodes, abandon, may, authorize, authorizeIn, reach, mutate };
}
