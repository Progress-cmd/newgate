import type { Permission } from '@newgate/module-authz';
import {
  DatabaseQueryError,
  newId,
  parseTenantId,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { contentDisposition } from '@newgate/platform/http';
import { z } from 'zod';
import {
  DepthLimitError,
  FavoriteLimitError,
  FileInUseError,
  FileTooLargeError,
  MoveCycleError,
  MoveOutOfShareError,
  NameTakenError,
  NotFoundError,
  NotReleasableError,
  PreviewUnavailableError,
  ScanBlockedError,
  ShareLimitError,
  TooManyUploadsError,
  UnknownSubjectError,
  UploadNotPendingError,
  ViewTimeoutError,
} from '../domain/errors.ts';
import {
  FILE_TYPES,
  type FileType,
  fileTypeOf,
  SEARCH_TYPES,
  type SearchType,
} from '../domain/file-type.ts';
import { normalizeName, withCopySuffix } from '../domain/names.ts';
import { isPreviewKind, type PreviewKind, previewKind } from '../domain/preview.ts';
import { parseRange } from '../domain/range.ts';
import { type BlobOrigin, isOwnEncryption, type ScanState } from '../domain/scan.ts';
import { searchWords } from '../domain/search.ts';
import { canMove, MAX_DEPTH } from '../domain/tree.ts';
import * as browse from '../infra/browse.ts';
import { textLockHolder } from '../domain/text-lock.ts';
import * as editing from '../infra/edit-sessions.ts';
import * as repo from '../infra/repository.ts';
import * as scans from '../infra/scans.ts';
import { countIssued } from '../infra/stats.ts';
import type { NodeKind, NodeRow } from '../infra/repository.ts';
import type { ScanSummary } from '../infra/scans.ts';

/** Analyse d'un contenu telle que l'acteur la voit : `mine` dit s'il en est le déposant (D-90). */
export type ScanView = Omit<ScanSummary, 'reason'> & {
  /** `protected` : chiffré par NewGate (D-114), donc ouvert à qui l'a créé, sans rien à libérer. */
  reason: ScanSummary['reason'] | 'protected';
  mine: boolean;
};
import { blobKey } from '../infra/s3/blob-storage.ts';
import * as tickets from '../infra/tickets.ts';
import * as uploads from '../infra/uploads.ts';
import * as versions from '../infra/versions.ts';
import {
  createDriveAccess,
  discardLater,
  DRIVE_NODE,
  type DriveAccessLevel,
  objects,
  strongest,
  DOWNLOAD_SECURITY_HEADERS,
  type DriveActor,
  type DriveDeps,
  head,
  newTicket,
  parseActor,
  tenantOfSecret,
  TICKET_TTL_SECONDS,
  ticketHash,
  uuid,
} from './access.ts';
import { type ArchiveJobsApi, createArchiveJobs } from './archive-jobs.ts';
import { type ArchiveApi, createArchives } from './archives.ts';
import { isDepositor, requireScanAccess, requireServable, scanRefusal } from './scan-access.ts';

export interface DriveNode {
  nodeId: string;
  kind: NodeKind;
  parentId: string | null;
  name: string;
  sizeBytes: number;
  createdAt: string;
  /** Date du contenu : ni un déplacement, ni un nouveau nom, ni la corbeille ne la changent. */
  updatedAt: string;
  trashedAt: string | null;
  /** Analyse du contenu courant d'un fichier (D-89, D-90) ; nul pour un dossier. */
  scan: ScanView | null;
  /** Ce que la visionneuse sait montrer du contenu courant (D-94) ; nul sinon, et sans origine de contenu. */
  preview: PreviewKind | null;
  /** Protégé par un mot de passe posé dans le fichier (D-115) ; faux tant que l'analyse n'est pas finie. */
  locked: boolean;
  /** Porte des macros (D-125) ; faux tant que l'analyse n'est pas finie. */
  macros: boolean;
  /** Type d'un fichier d'après son nom (D-102) ; nul pour un dossier. */
  type: FileType | null;
  /** Dans les favoris de l'acteur (D-102). */
  favorite: boolean;
  /** Propriétaire : celui de l'arbre, jamais qui a déposé le fichier (D-122). */
  ownerId: string;
  /** Ce que l'acteur peut en faire. */
  access: DriveAccessLevel;
  /** Partagé lui-même avec quelqu'un ; dit au seul propriétaire. */
  shared: boolean;
  /** Qui l'a mis à la corbeille, si ce n'est pas l'acteur. */
  trashedBy: string | null;
}

/** Une personne ou un groupe à qui un élément est partagé. */
export interface ShareSubject {
  type: 'user' | 'group';
  id: string;
}

export interface DriveShare {
  subject: ShareSubject;
  permission: 'viewer' | 'editor';
  /** Le dossier partagé d'où vient cet accès ; nul s'il est donné ici. */
  from: { nodeId: string; name: string } | null;
}

export interface DriveNodeWithPath extends DriveNode {
  /** Ancêtres visibles de l'acteur, du plus haut au parent : la racine, ou le dossier partagé. */
  path: { nodeId: string; name: string }[];
}

export interface DriveVersion {
  /** null : le contenu courant. */
  versionId: string | null;
  sizeBytes: number;
  authorId: string;
  /** Date à laquelle ce contenu est devenu courant. */
  at: string;
  /** Analyse de ce contenu : le statut est porté par le contenu, donc par la version. */
  scan: ScanView;
}

export interface DrivePage {
  items: DriveNode[];
  next: string | null;
}

export interface DrivePageWithPaths {
  items: DriveNodeWithPath[];
  next: string | null;
}

/** Tri d'un dossier (D-102) : par nom croissant par défaut, dossiers toujours d'abord. */
export interface DriveListOptions {
  cursor?: string;
  limit: number;
  sort?: 'name' | 'modified' | 'size';
  order?: 'asc' | 'desc';
  /** Seulement les fichiers de ce type. */
  type?: FileType;
}

export interface DriveApi extends ArchiveApi, ArchiveJobsApi {
  /** Racine de l'utilisateur, créée avec sa relation `owner` à la première demande. */
  getRoot(tenantId: TenantId, actor: DriveActor): Promise<DriveNode>;
  getNode(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveNodeWithPath>;
  listChildren(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    opts: DriveListOptions,
  ): Promise<DrivePage>;
  /**
   * Éléments de l'acteur, ou partagés avec lui, qui remplissent chaque critère (D-102, D-130) ; un au moins. `q` : le nom
   * contient chaque mot, sans casse ni accents. `since` compris, `before` non : instants ISO de la modification.
   * `within` : sous ce dossier, `NotFoundError` s'il ne lui est pas ouvert. Rien de ce qu'un dossier à la corbeille
   * masque.
   */
  search(
    tenantId: TenantId,
    actor: DriveActor,
    opts: {
      q?: string;
      type?: SearchType;
      since?: string;
      before?: string;
      owner?: string;
      within?: string;
      cursor?: string;
      limit: number;
    },
  ): Promise<DrivePageWithPaths>;
  /** Derniers fichiers modifiés de l'arbre de l'acteur, 50 au plus ; `next` toujours nul. */
  listRecent(
    tenantId: TenantId,
    actor: DriveActor,
    opts: { limit: number },
  ): Promise<DrivePageWithPaths>;
  listFavorites(
    tenantId: TenantId,
    actor: DriveActor,
    opts: { cursor?: string; limit: number },
  ): Promise<DrivePageWithPaths>;
  /**
   * Partage un élément, ou change l'accès donné (D-122). Propriétaire seul, jamais la racine ; un fichier doit être
   * sain et relu. `UnknownSubjectError` pour qui n'est pas un membre actif ou un groupe ; `ShareLimitError` au-delà de
   * MAX_SHARES.
   */
  share(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    grant: { subject: ShareSubject; permission: 'viewer' | 'editor' },
  ): Promise<void>;
  /** Retire cet accès ; répétable. Un accès hérité se retire sur le dossier dont il vient. */
  unshare(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    subject: ShareSubject,
  ): Promise<void>;
  /** Qui a accès : d'abord ce qui est donné ici, puis ce qui vient des dossiers. Propriétaire seul. */
  listShares(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<DriveShare[]>;
  /** Ce que d'autres ont partagé avec l'acteur, sans ce qu'un dossier partagé contient déjà. */
  listShared(
    tenantId: TenantId,
    actor: DriveActor,
    opts: { cursor?: string; limit: number },
  ): Promise<DrivePageWithPaths>;
  /** Répétable. `FavoriteLimitError` au-delà de MAX_FAVORITES ; 404 pour la racine. */
  setFavorite(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    favorite: boolean,
  ): Promise<void>;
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
  /**
   * Au parent d'origine s'il est vivant et modifiable, sinon à la racine ; nom suffixé si pris. Qui n'est pas le
   * propriétaire ne rend que ce qu'il a supprimé.
   */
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
   * Ticket d'aperçu d'un fichier lisible par l'acteur, ou d'une de ses versions, valable 10 minutes (D-94) :
   * adresse de la page de visionneuse, le ticket dans le fragment. `ScanBlockedError` selon le statut ;
   * `PreviewUnavailableError` pour le format, la taille, ou des aperçus désactivés (sans origine de contenu).
   */
  issuePreview(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    versionId?: string,
  ): Promise<{ kind: PreviewKind; url: string; expiresAt: string }>;
  /**
   * Une requête de la visionneuse, sans jeton : ticket, compte, droit et statut du contenu du ticket
   * revérifiés. null si le ticket ne donne pas (ou plus) accès (404 identique). `guard` enveloppe la
   * transaction de vérification : il la borne, ou lève avant toute connexion à la base. `admit` prend la
   * place de transfert avant la lecture de l'objet ; s'il lève, la requête n'est pas décomptée du ticket.
   */
  openPreview(
    ticket: string,
    range: string | undefined,
    opts?: {
      ifRange?: string;
      guard?: <T>(check: () => Promise<T>) => Promise<T>;
      admit?: (userKey: string) => void;
    },
  ): Promise<(DownloadResponse & { mediaType: string }) | null>;
  /**
   * Libère un contenu inanalysable (`encrypted`, `bomb`, `limits`) : il se télécharge ensuite, par son déposant seul
   * (D-90). Le contenu courant, ou la version désignée. `NotReleasableError` pour tout autre statut ; 404 pour qui
   * n'est pas le déposant. Sans effet sur un contenu déjà libéré. `blobId` : pour le journal de l'appelant.
   */
  release(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    versionId?: string,
  ): Promise<{ node: DriveNode; blobId: string }>;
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

/** Requêtes au plus par ticket : un ticket n'est pas un lien public (docs/securite/drive.md, D2). */
export const MAX_TICKET_USES = 32;

/** Durée de validité d'un ticket d'aperçu (D-94). */
export const PREVIEW_TICKET_TTL_SECONDS = 600;
/** Requêtes au plus par ticket d'aperçu : un PDF se lit par plages. */
export const PREVIEW_TICKET_MAX_USES = 512;

/**
 * En-têtes de toute réponse de `GET /d`, avec le type reconnu (D-94) : affiché par la page de visionneuse
 * seulement, jamais comme document. Les en-têtes CORS sont ceux de la route.
 */
export const PREVIEW_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "sandbox; default-src 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
};

export interface DriveUsage {
  usedBytes: number;
  reservedBytes: number;
  limitBytes: number;
  /** Taille maximale d'un fichier : min(droit d'usage, plafond de déploiement) (D-47). */
  maxFileBytes: number;
}

/** Sessions ouvertes au plus par utilisateur (docs/securite/drive.md, D3). */
export const MAX_OPEN_UPLOADS = 100;

/** Favoris au plus par utilisateur (D-102), ceux que la corbeille masque compris. */
export const MAX_FAVORITES = 1000;

/** Personnes et groupes au plus sur un même élément. */
export const MAX_SHARES = 100;

/** Éléments partagés avec une personne, au plus, lus par « Partagés avec moi ». */
const MAX_SHARED_OBJECTS = 1000;
/** Éléments dont authz dit les droits, au plus, en une question. */
const MAX_ASKED = 1000;

/** Longueur d'un curseur : il porte un nom, 255 idéogrammes au plus (765 octets, 1 020 en base64). */
export const MAX_CURSOR_LENGTH = 2048;

const pageSchema = z
  .object({
    cursor: z.string().max(MAX_CURSOR_LENGTH).optional(),
    limit: z.number().int().min(1).max(200),
  })
  .strict();
const listSchema = pageSchema.extend({
  sort: z.enum(['name', 'modified', 'size']).default('name'),
  order: z.enum(['asc', 'desc']).default('asc'),
  type: z.enum(FILE_TYPES).optional(),
});
/** Un instant, en UTC : Postgres ne lit ni l'an 0, ni un décalage de plus de 15:59. */
const instant = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine((at) => at.getUTCFullYear() >= 1 && at.getUTCFullYear() <= 9999)
  .transform((at) => at.toISOString());
const searchSchema = pageSchema
  .extend({
    q: z
      .string()
      .transform((q, ctx) => {
        const words = searchWords(q);
        if (words !== null) return words;
        // Sans la valeur reçue : le texte cherché ne va jamais dans une erreur.
        ctx.addIssue({ code: 'custom', message: 'texte cherché refusé' });
        return z.NEVER;
      })
      .optional(),
    type: z.enum(SEARCH_TYPES).optional(),
    since: instant.optional(),
    before: instant.optional(),
    owner: z.union([z.enum(['me', 'others']), z.uuid()]).optional(),
    within: z.string().optional(),
  })
  .refine((o) => [o.q, o.type, o.since, o.before, o.owner, o.within].some((v) => v !== undefined), {
    error: 'rien à chercher',
  });
const recentSchema = z.object({ limit: z.number().int().min(1).max(50) }).strict();
const pathsSchema = z.array(z.string().min(1).max(8192)).min(1).max(500);
const patchSchema = z
  .object({ name: z.string().optional(), parentId: z.string().optional() })
  .strict()
  .refine((p) => p.name !== undefined || p.parentId !== undefined, {
    error: 'rien à modifier',
  });
// Un nom que Postgres refuserait (U+0000, surrogate isolé) ne vient pas d'un curseur émis ici.
const nameInCursor = z.string().refine((s) => !/[\p{Cs}\0]/u.test(s));
const sortedValue = {
  name: z.null(),
  modified: z.iso.datetime().regex(/^[1-9]/),
  size: z.number().int().min(0),
};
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

/** Curseur d'une liste triée ; celui d'un autre tri est refusé. */
const encodePosition = (sort: browse.Sort, last: NodeRow): string => {
  const at = browse.positionOf(sort, last);
  return encodeCursor([sort.key, sort.desc, at.file, at.value, at.nameKey, at.nodeId]);
};

function decodePosition(sort: browse.Sort, cursor: string | undefined): browse.Position | null {
  const schema = z.tuple([
    z.literal(sort.key),
    z.literal(sort.desc),
    z.boolean(),
    sortedValue[sort.key] as z.ZodType<string | number | null>,
    nameInCursor,
    z.uuid(),
  ]);
  const at = decodeCursor(schema, cursor);
  return at === null ? null : { file: at[2], value: at[3], nameKey: at[4], nodeId: at[5] };
}

const BY_NAME: browse.Sort = { key: 'name', desc: false };

const scanView = (
  scan: ScanSummary & Pick<ScanState, 'origin' | 'readThrough'>,
  mine: boolean,
): ScanView => {
  const { status, reason, signature, released } = scan;
  // Sain, mais pas encore relu par NewGate : les autres ne peuvent rien en faire (D-122).
  if (status === 'clean' && !mine && !scan.readThrough) {
    return { status: 'pending', reason: null, signature: null, released: false, mine };
  }
  return isOwnEncryption(scan)
    ? { status, reason: 'protected', signature, released: true, mine }
    : { status, reason, signature, released, mine };
};

const shareSchema = z
  .object({
    subject: z.object({ type: z.enum(['user', 'group']), id: z.uuid() }).strict(),
    permission: z.enum(['viewer', 'editor']),
  })
  .strict();

/** L'ensemble de sujets d'authz que désigne un partage : la personne, ou les membres du groupe. */
const authzSubject = ({ type, id }: ShareSubject) =>
  type === 'group' ? ({ type, id, relation: 'member' } as const) : ({ type, id } as const);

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
  const { db, authz, identity, storage, contentUrl } = deps;
  const previews = contentUrl !== undefined;
  const access = createDriveAccess(deps);
  const { limits, claimSpace, countNodes, abandon, may, authorize, authorizeIn, reach, mutate } =
    access;

  /**
   * Les nœuds tels que l'acteur les voit : analyse du contenu courant, aperçu, favoris et droits, une requête pour tous
   * à chaque fois. `inherited` : ce que leur dossier, ou celui de chacun, lui donne déjà ; le propriétaire de l'arbre a
   * tout.
   */
  async function toNodes(
    tx: TenantDb,
    tenantId: TenantId,
    rows: readonly NodeRow[],
    { userId }: DriveActor,
    inherited: DriveAccessLevel | null | ReadonlyMap<string, DriveAccessLevel>,
  ): Promise<DriveNode[]> {
    const above = (nodeId: string) =>
      typeof inherited === 'object' && inherited !== null
        ? (inherited.get(nodeId) ?? null)
        : inherited;
    const ids = rows.map((r) => r.nodeId);
    const found = await scans.scansOfNodes(
      tx,
      rows.filter((r) => r.kind === 'file').map((r) => r.nodeId),
    );
    const favorites = await browse.favoritesAmong(tx, userId, ids);
    const own = rows.filter((r) => r.ownerId === userId);
    const others = rows.filter((r) => r.ownerId !== userId);
    const given = new Set(
      (await authz.listGrants(tenantId, objects(own)))
        .filter((g) => g.permission !== 'owner')
        .map((g) => g.object.id),
    );
    const held = await authz.permissionsOn(tenantId, {
      subject: { type: 'user', id: userId },
      objects: objects(others),
    });
    return rows.map((r) => {
      const content = found.get(r.nodeId);
      const mine = content !== undefined && isDepositor(content.depositorId, r.ownerId, userId);
      const scan = content === undefined ? null : scanView(content.facts.scan, mine);
      const kind =
        previews && r.trashedAt === null && scan?.status === 'clean' && content !== undefined
          ? previewKind(content.facts)
          : null;
      // Sans droit trouvé (retiré à l'instant), le moins possible.
      const level =
        r.ownerId === userId
          ? 'owner'
          : (strongest(above(r.nodeId), held.get(r.nodeId)) ?? 'viewer');
      return {
        nodeId: r.nodeId,
        kind: r.kind,
        parentId: r.parentId,
        name: r.name,
        sizeBytes: r.sizeBytes,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
        trashedAt: r.trashedAt === null ? null : r.trashedAt.toISOString(),
        scan,
        preview: kind !== null && isPreviewKind(kind) ? kind : null,
        locked: content?.facts.locked ?? false,
        macros: content?.facts.macros ?? false,
        type: r.kind === 'file' ? fileTypeOf(r.name) : null,
        favorite: favorites.has(r.nodeId),
        ownerId: r.ownerId,
        access: level,
        shared: given.has(r.nodeId),
        trashedBy: r.trashedBy === userId ? null : r.trashedBy,
      };
    });
  }

  /** Un nœud, avec le chemin que l'acteur en voit. */
  async function toOneNode(
    tx: TenantDb,
    tenantId: TenantId,
    row: NodeRow,
    actor: DriveActor,
  ): Promise<DriveNodeWithPath> {
    const c = await repo.chain(tx, row.nodeId);
    const seen = await reach(tenantId, actor, c);
    const [node] = await toNodes(tx, tenantId, [row], actor, seen.access);
    if (node === undefined) throw new Error('nœud sans résultat');
    return {
      ...node,
      parentId: seen.top === 0 ? null : node.parentId,
      path: c
        .slice(1, seen.top + 1)
        .reverse()
        .map((n) => ({ nodeId: n.nodeId, name: n.name })),
    };
  }

  /**
   * Le contenu que vise ce ticket, si la personne peut encore le lire. Remplacé depuis l'émission, c'est une ancienne
   * version : il faut pouvoir écrire (D-123).
   */
  async function ticketContent(
    tx: TenantDb,
    tenantId: TenantId,
    use: { userId: string; nodeId: string; blobId: string },
  ) {
    const c = await authorize(tx, tenantId, { userId: use.userId }, use.nodeId, 'viewer');
    const node = head(c);
    const current = (await tickets.currentBlob(tx, node.nodeId)) === use.blobId;
    if (!current && !(await may(tenantId, { userId: use.userId }, 'editor', c))) return null;
    const content = await tickets.fileContent(tx, node.nodeId, use.blobId);
    return content === null ? null : { node, content };
  }

  /**
   * Après un accès retiré ou réduit : lève le verrou de chaque document que plus personne ne peut enregistrer. Sans
   * cela, son propriétaire ne pourrait ni le supprimer ni le restaurer avant la fin du verrou.
   */
  async function freeLocks(tx: TenantDb, tenantId: TenantId, nodeId: string): Promise<void> {
    for (const locked of await editing.locksUnder(tx, nodeId)) {
      const c = await repo.chain(tx, locked);
      let writer = false;
      // Un texte n'a qu'une personne qui écrit ; un document Office, toutes celles qui l'ont ouvert.
      const holder = textLockHolder((await editing.liveLock(tx, locked))?.lockId ?? '');
      const writers = holder === null ? await editing.writersOf(tx, locked) : [holder];
      for (const userId of writers) {
        writer =
          (await identity.isActive(tenantId, userId)) &&
          (await may(tenantId, { userId }, 'editor', c));
        if (writer) break;
      }
      if (!writer) await editing.deleteLock(tx, locked);
    }
  }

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
    const object = { type: DRIVE_NODE, id: root.nodeId };
    if (!(await authz.check(id, { subject: owner, permission: 'owner', object }))) {
      await authz.writeRelations(id, [{ object, relation: 'owner', subject: owner }]);
    }
    return db.withTenant(id, (tx) => toOneNode(tx, id, root, actor));
  }

  /** Transaction dont ce refus de Postgres (SQLSTATE) devient `refusal`. */
  async function onSqlState<R>(
    sqlState: string,
    refusal: Error,
    tenantId: TenantId,
    fn: (tx: TenantDb) => Promise<R>,
  ): Promise<R> {
    try {
      return await db.withTenant(tenantId, fn);
    } catch (error) {
      if (error instanceof DatabaseQueryError && error.sqlState === sqlState) throw refusal;
      throw error;
    }
  }

  /** Les `limit` premières lignes, et le curseur de la suite s'il en reste. */
  function cut(rows: NodeRow[], limit: number, sort: browse.Sort) {
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    const more = rows.length > limit && last !== undefined;
    return { items, next: more ? encodePosition(sort, last) : null };
  }

  /**
   * Les nœuds avec leur chemin, chez soi comme chez les autres. Chez un autre, rien n'est nommé au-dessus du plus haut
   * élément ouvert à l'acteur (D-122), et un accès retiré à l'instant retire le nœud.
   */
  async function withPaths(
    tx: TenantDb,
    tenantId: TenantId,
    rows: readonly NodeRow[],
    actor: DriveActor,
  ): Promise<DriveNodeWithPath[]> {
    const paths = await browse.paths(tx, rows);
    const pathOf = (nodeId: string) => paths.get(nodeId) ?? [];
    const others = rows.filter((r) => r.ownerId !== actor.userId);
    const asked = [
      ...new Set(others.flatMap((r) => [r.nodeId, ...pathOf(r.nodeId).map((p) => p.nodeId)])),
    ];
    const held = new Map<string, Permission>();
    for (let i = 0; i < asked.length; i += MAX_ASKED) {
      const part = await authz.permissionsOn(tenantId, {
        subject: { type: 'user', id: actor.userId },
        objects: asked.slice(i, i + MAX_ASKED).map((nodeId) => ({ type: DRIVE_NODE, id: nodeId })),
      });
      for (const [nodeId, permission] of part) held.set(nodeId, permission);
    }
    const inherited = new Map<string, DriveAccessLevel>();
    const seen = new Map<string, browse.PathStep[]>();
    for (const { nodeId } of others) {
      const path = pathOf(nodeId);
      const top = path.findIndex((step) => held.has(step.nodeId));
      let access = strongest(null, held.get(nodeId));
      for (const step of path) access = strongest(access, held.get(step.nodeId));
      if (access === null) continue;
      inherited.set(nodeId, access);
      seen.set(nodeId, top < 0 ? [] : path.slice(top));
    }
    const visible = rows.filter((r) => r.ownerId === actor.userId || inherited.has(r.nodeId));
    const nodes = await toNodes(tx, tenantId, visible, actor, inherited);
    return nodes.map((n) => {
      const path = seen.get(n.nodeId) ?? pathOf(n.nodeId);
      return { ...n, parentId: path.length === 0 ? null : n.parentId, path };
    });
  }

  /**
   * Vue de tout l'arbre de l'acteur, avec le chemin de chaque élément. Bornée à sa propre racine : ce qu'on lui a
   * partagé n'y entre pas (D-122), seulement dans `listShared`.
   */
  async function view(
    tenantId: TenantId,
    actor: DriveActor,
    limit: number,
    read: (tx: TenantDb, rootId: string, userId: string) => Promise<NodeRow[]>,
  ): Promise<DrivePageWithPaths> {
    const id = parseTenantId(tenantId);
    const { userId } = parseActor(actor);
    return onSqlState('57014', new ViewTimeoutError(), id, async (tx) => {
      await browse.boundView(tx);
      const root = await repo.rootOfOwner(tx, userId);
      if (root === null) return { items: [], next: null };
      const { items, next } = cut(await read(tx, root.nodeId, userId), limit, BY_NAME);
      return { items: await withPaths(tx, id, items, { userId }), next };
    });
  }

  /** Le contenu entier, ou la seule plage demandée (`If-Range` respecté) : D-46, D-94. */
  async function serve(
    tenantId: TenantId,
    content: { blobId: string; sizeBytes: number; sha256: string },
    opts: { range?: string; ifRange?: string },
    security: Readonly<Record<string, string>>,
    described: Readonly<Record<string, string>> = {},
  ): Promise<DownloadResponse> {
    const size = content.sizeBytes;
    const etag = `"${content.sha256}"`;
    let range = parseRange(opts.range, size);
    if (opts.ifRange !== undefined && opts.ifRange !== etag) range = null;
    if (range === 'unsatisfiable') {
      return {
        status: 416,
        headers: { ...security, 'content-range': `bytes */${String(size)}` },
        body: null,
      };
    }
    const headers = { ...security, ...described, etag, 'accept-ranges': 'bytes' };
    const key = blobKey(tenantId, content.blobId);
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
  }

  /** Met à la corbeille ; `check` peut encore s'y opposer en levant, sous le verrou de l'arbre. */
  async function trashIf(
    id: TenantId,
    actor: DriveActor,
    nodeId: string,
    check: (tx: TenantDb) => Promise<void>,
  ): Promise<void> {
    await mutate(id, [nodeId], async (tx) => {
      const node = head(await authorizeIn(tx, id, actor, nodeId));
      // Vaut aussi pour un descendant que l'acteur ne verrait pas : seul le refus est dit.
      if (await editing.subtreeInUse(tx, node.nodeId)) throw new FileInUseError();
      await check(tx);
      await repo.markTrashed(tx, node.nodeId, actor.userId);
    });
  }

  const api: DriveApi = {
    ...createArchives(deps, access),
    ...createArchiveJobs(deps, access, trashIf),

    getRoot,

    async getNode(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'viewer');
        return toOneNode(tx, id, head(c), a);
      });
    },

    async listChildren(tenantId, actor, parentId, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { cursor, limit, sort: key, order, type } = listSchema.parse(opts);
      const sort: browse.Sort = { key, desc: order === 'desc' };
      const after = decodePosition(sort, cursor);
      return db.withTenant(id, async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'viewer');
        if (head(c).kind === 'file') throw new NotFoundError();
        const page = await browse.children(tx, parentId, sort, { after, limit: limit + 1, type });
        const { items, next } = cut(page, limit, sort);
        const { access: inherited } = await reach(id, a, c);
        return { items: await toNodes(tx, id, items, a, inherited), next };
      });
    },

    async search(tenantId, actor, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const {
        q: words = [],
        cursor,
        limit,
        type,
        since,
        before,
        owner,
        within,
      } = searchSchema.parse(opts);
      const after = decodePosition(BY_NAME, cursor);
      const mine = owner === 'me' || owner === a.userId;
      const sharedIds =
        within !== undefined || mine
          ? []
          : await authz.listObjects(id, {
              subject: { type: 'user', id: a.userId },
              permission: 'viewer',
              objectType: DRIVE_NODE,
              limit: MAX_SHARED_OBJECTS,
            });
      return onSqlState('57014', new ViewTimeoutError(), id, async (tx) => {
        await browse.boundView(tx);
        let scope: browse.SearchScope;
        if (within !== undefined) {
          // Qui voit un dossier voit ce qu'il contient ; tout autre dossier est introuvable.
          if (head(await authorize(tx, id, a, within, 'viewer')).kind === 'file') {
            throw new NotFoundError();
          }
          scope = { within };
        } else {
          const root = owner === undefined || mine ? await repo.rootOfOwner(tx, a.userId) : null;
          scope = { rootId: root?.nodeId ?? null, sharedIds };
        }
        const rows = await browse.search(
          tx,
          a.userId,
          scope,
          {
            words,
            since,
            before,
            owner:
              owner === undefined
                ? undefined
                : owner === 'others'
                  ? { id: a.userId, not: true }
                  : { id: mine ? a.userId : owner, not: false },
          },
          { after, limit: limit + 1, type },
        );
        const { items, next } = cut(rows, limit, BY_NAME);
        return { items: await withPaths(tx, id, items, a), next };
      });
    },

    async listRecent(tenantId, actor, opts) {
      const { limit } = recentSchema.parse(opts);
      return view(tenantId, actor, limit, (tx, rootId) => browse.recent(tx, rootId, limit));
    },

    async listFavorites(tenantId, actor, opts) {
      const { cursor, limit } = pageSchema.parse(opts);
      const after = decodePosition(BY_NAME, cursor);
      return view(tenantId, actor, limit, (tx, rootId, userId) =>
        browse.favorites(tx, rootId, userId, { after, limit: limit + 1 }),
      );
    },

    async share(tenantId, actor, nodeId, rawGrant) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { subject, permission } = shareSchema.parse(rawGrant);
      // Sous le verrou de l'arbre : deux partages simultanés ne passent pas le plafond.
      await mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'owner'));
        if (node.kind === 'root') throw new NotFoundError();
        const known =
          subject.type === 'group'
            ? await identity.hasGroup(id, subject.id)
            : subject.id !== node.ownerId && (await identity.isActive(id, subject.id));
        const object = { type: DRIVE_NODE, id: node.nodeId };
        const given = await authz.listGrants(id, [object]);
        const already = given.some((g) => g.subject.id === subject.id);
        // Changer un accès donné reste possible quand le compte a été désactivé depuis.
        if (!known && !(already && subject.id !== node.ownerId)) throw new UnknownSubjectError();
        if (!already && given.length >= MAX_SHARES) throw new ShareLimitError();
        if (node.kind === 'file') {
          const blobId = await tickets.currentBlob(tx, node.nodeId);
          if (blobId === null) throw new NotFoundError();
          await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'share');
        }
        await authz.setPermission(id, { object, subject: authzSubject(subject), permission });
        if (already && permission === 'viewer') await freeLocks(tx, id, node.nodeId);
      });
    },

    async unshare(tenantId, actor, nodeId, rawSubject) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const subject = shareSchema.shape.subject.parse(rawSubject);
      await mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'owner'));
        await authz.setPermission(id, {
          object: { type: DRIVE_NODE, id: node.nodeId },
          subject: authzSubject(subject),
          permission: null,
        });
        await freeLocks(tx, id, node.nodeId);
      });
    },

    async listShares(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'owner');
        const grants = await authz.listGrants(id, objects(c));
        return c.flatMap((n, i) =>
          grants
            .filter((g) => g.object.id === n.nodeId && g.permission !== 'owner')
            .map((g) => ({
              subject: {
                type: g.subject.type === 'group' ? ('group' as const) : ('user' as const),
                id: g.subject.id,
              },
              permission: g.permission === 'editor' ? ('editor' as const) : ('viewer' as const),
              from: i === 0 ? null : { nodeId: n.nodeId, name: n.name },
            })),
        );
      });
    },

    async listShared(tenantId, actor, opts) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { cursor, limit } = pageSchema.parse(opts);
      const after = decodePosition(BY_NAME, cursor);
      const ids = await authz.listObjects(id, {
        subject: { type: 'user', id: a.userId },
        permission: 'viewer',
        objectType: DRIVE_NODE,
        limit: MAX_SHARED_OBJECTS,
      });
      return onSqlState('57014', new ViewTimeoutError(), id, async (tx) => {
        await browse.boundView(tx);
        const page = await browse.shared(tx, a.userId, ids, { after, limit: limit + 1 });
        const { items, next } = cut(page, limit, BY_NAME);
        const nodes = await toNodes(tx, id, items, a, null);
        // Le dossier qui les contient n'est pas à montrer.
        return { items: nodes.map((n) => ({ ...n, parentId: null, path: [] })), next };
      });
    },

    async setFavorite(tenantId, actor, nodeId, favorite) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      // Clé étrangère refusée : l'élément a été effacé pendant l'attente du verrou.
      await onSqlState('23503', new NotFoundError(), id, async (tx) => {
        // Un favori que la corbeille masque compte dans le plafond : il doit pouvoir être retiré.
        const node = head(await authorize(tx, id, a, nodeId, 'viewer', { trashed: !favorite }));
        if (node.kind === 'root') throw new NotFoundError();
        // La vue des favoris ne montre que son propre arbre : un favori ailleurs compterait sans jamais s'y voir.
        if (favorite && node.ownerId !== a.userId) throw new NotFoundError();
        if (!favorite) await browse.removeFavorite(tx, a.userId, node.nodeId);
        else if (!(await browse.addFavorite(tx, id, a.userId, node.nodeId, MAX_FAVORITES))) {
          throw new FavoriteLimitError();
        }
      });
    },

    async createFolder(tenantId, actor, parentId, rawName) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { name, key } = normalizeName(rawName);
      const bounds = await limits(id);
      return mutate(id, [parentId], async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'editor');
        const parent = head(c);
        if (parent.kind === 'file') throw new NotFoundError();
        if (c.length + 1 > MAX_DEPTH) throw new DepthLimitError();
        await freeChild(tx, parent.nodeId, key);
        await countNodes(tx, id, 1, bounds);
        const row = { nodeId: newId(), parent, name, nameKey: key };
        return toOneNode(tx, id, await repo.insertFolder(tx, id, row), a);
      });
    },

    async ensureFolders(tenantId, actor, parentId, rawPaths) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const paths = pathsSchema.parse(rawPaths);
      const parsed = paths.map((p) => ({ path: p, segments: p.split('/').map(normalizeName) }));
      const bounds = await limits(id);
      return mutate(id, [parentId], async (tx) => {
        const c = await authorize(tx, id, a, parentId, 'editor');
        const base = head(c);
        if (base.kind === 'file') throw new NotFoundError();
        const known = new Map<string, { nodeId: string; kind: NodeRow['kind'] }>();
        const missing = new Map<string, Parameters<typeof repo.insertNodes>[4][number]>();
        const result: Record<string, string> = {};
        for (const { path, segments } of parsed) {
          if (c.length + segments.length > MAX_DEPTH) throw new DepthLimitError();
          let parent: { nodeId: string; kind: NodeRow['kind'] } = base;
          for (const { name, key } of segments) {
            const slot = `${parent.nodeId}/${key}`;
            // Un dossier qui n'existe pas encore n'a pas d'enfant à chercher.
            let child =
              known.get(slot) ??
              (missing.has(parent.nodeId) ? null : await repo.liveChild(tx, parent.nodeId, key));
            if (child === null) {
              child = { nodeId: newId(), kind: 'folder' };
              missing.set(child.nodeId, {
                nodeId: child.nodeId,
                parentId: parent.nodeId,
                name,
                nameKey: key,
                blobId: null,
                sizeBytes: 0,
              });
            } else if (child.kind !== 'folder') {
              throw new NameTakenError();
            }
            known.set(slot, child);
            parent = child;
          }
          result[path] = parent.nodeId;
        }
        if (missing.size > 0) {
          await countNodes(tx, id, missing.size, bounds);
          await repo.insertNodes(tx, id, base, a.userId, [...missing.values()]);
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
        const c = await authorizeIn(tx, id, a, nodeId);
        const node = head(c);
        let parent = c[1];
        if (parent === undefined) throw new NotFoundError();
        if (patch.parentId !== undefined && patch.parentId !== node.parentId) {
          const t = await authorize(tx, id, a, patch.parentId, 'editor');
          const target = head(t);
          if (target.kind === 'file') throw new NotFoundError();
          // Le propriétaire d'un arbre y range tout où il veut ; les autres restent sous le plus haut dossier où ils
          // peuvent écrire. D'un arbre à l'autre, l'élément changerait de propriétaire.
          const { editorTop } = await reach(id, a, c);
          const within = c[editorTop]?.nodeId;
          if (target.rootId !== node.rootId || !t.some((n) => n.nodeId === within)) {
            throw new MoveOutOfShareError();
          }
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
        return toOneNode(
          tx,
          id,
          await repo.placeNode(tx, node.nodeId, { parent, name, nameKey }),
          a,
        );
      });
    },

    async trash(tenantId, actor, nodeId) {
      await trashIf(parseTenantId(tenantId), parseActor(actor), nodeId, () => Promise.resolve());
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
        return { items: await toNodes(tx, id, items, a, 'owner'), next };
      });
    },

    async restore(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return mutate(id, [nodeId], async (tx) => {
        const c = await authorizeIn(tx, id, a, nodeId, { trashed: true });
        const node = head(c);
        if (node.trashedAt === null) throw new NotFoundError();
        // Ce que le propriétaire a supprimé, lui seul le remet : les autres ne rendent que ce qu'ils ont supprimé.
        if (node.ownerId !== a.userId && node.trashedBy !== a.userId) throw new NotFoundError();
        const above = c.slice(1);
        const root = c.at(-1);
        if (root === undefined) throw new NotFoundError();
        const parentAlive = above.every((n) => n.trashedAt === null);
        const parent =
          parentAlive && above.length > 0 && (await may(id, a, 'editor', above))
            ? head(above)
            : root;
        // À la racine : chez son propriétaire, donc par lui seul.
        if (parent === root && root.ownerId !== a.userId) throw new NotFoundError();
        for (let n = 1; n <= MAX_COPY_SUFFIX; n++) {
          const candidate = n === 1 ? node.name : withCopySuffix(node.name, n, kindOf(node));
          const { name, key } = normalizeName(candidate);
          if ((await repo.liveChild(tx, parent.nodeId, key)) === null) {
            return toOneNode(
              tx,
              id,
              await repo.placeNode(tx, node.nodeId, { parent, name, nameKey: key }),
              a,
            );
          }
        }
        throw new NameTakenError();
      });
    },

    async emptyTrash(tenantId, actor) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const root = await getRoot(id, a);
      const erased = await mutate(id, [root.nodeId], async (tx) => {
        await authorize(tx, id, a, root.nodeId, 'editor');
        const purged = await repo.purgeTrash(tx, root.nodeId);
        // Sessions qui visaient un dossier effacé : réservation rendue, contenu éventuel effacé.
        const sessions = purged.sessions;
        if (sessions.reservedBytes > 0) await uploads.release(tx, sessions.reservedBytes);
        await uploads.forget(tx, purged.usedBytes);
        await uploads.removeNodes(tx, purged.nodeIds.length);
        await discardLater(tx, [...purged.blobIds, ...sessions.blobIds]);
        return purged.nodeIds;
      });
      // Pas de transaction commune avec authz. Un partage resté là ne donne accès à rien : aucun identifiant ne ressert.
      await authz.forgetObjects(id, DRIVE_NODE, erased);
      return { deleted: erased.length };
    },

    async startUpload(tenantId, actor, input) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const { parentId, name: rawName, sizeBytes } = startSchema.parse(input);
      const { name, key } = normalizeName(rawName);
      const bounds = await limits(id);
      if (sizeBytes > bounds.maxFile) throw new FileTooLargeError(bounds.maxFile);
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
        await claimSpace(tx, id, a.userId, { bytes: sizeBytes, nodes: 1 }, bounds);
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
        const bounds = await limits(id);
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
          await countNodes(tx, id, 1, bounds);
          const node = await repo.insertFile(tx, id, {
            nodeId: newId(),
            parent,
            name: session.name,
            nameKey: session.nameKey,
            blobId: session.blobId,
            sizeBytes: stored.bytes,
            authorId: a.userId,
          });
          return toOneNode(tx, id, node, a);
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
        // Une ancienne version peut contenir ce qui a été retiré avant le partage : pas pour un simple lecteur.
        const node = head(await authorize(tx, id, a, nodeId, 'editor'));
        if (node.kind !== 'file') throw new NotFoundError();
        const rows = await versions.listVersions(tx, node.nodeId);
        return rows.map(({ depositorId, ...r }) => ({
          ...r,
          at: r.at.toISOString(),
          scan: scanView(r.scan, isDepositor(depositorId, node.ownerId, a.userId)),
        }));
      });
    },

    async restoreVersion(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'editor'));
        const content = await versionOf(tx, node, versionId);
        // Restaurer rend ce contenu courant avec son statut : un infected ne revient jamais (D-90).
        await requireScanAccess(
          tx,
          { blobId: content.blobId, fileOwnerId: node.ownerId },
          a.userId,
          'download',
        );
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
        return toOneNode(tx, id, head(await repo.chain(tx, node.nodeId)), a);
      });
    },

    async issueDownload(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return db.withTenant(id, async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, reading(versionId)));
        // Le fichier d'abord, sur les deux chemins : même ordre de verrous qu'un enregistrement.
        const current = await tickets.currentBlob(tx, node.nodeId);
        const blobId =
          versionId === undefined ? current : (await versionOf(tx, node, versionId)).blobId;
        if (blobId === null) throw new NotFoundError();
        await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'download');
        const ticket = newTicket(id);
        const expiresAt = await tickets.insertTicket(tx, id, {
          hash: ticketHash(ticket),
          userId: a.userId,
          nodeId: node.nodeId,
          blobId,
          ttlSeconds: TICKET_TTL_SECONDS,
          purpose: 'download',
        });
        await countIssued(tx, id, 'downloads');
        return { url: `/api/v1/drive/downloads/${ticket}`, expiresAt: expiresAt.toISOString() };
      });
    },

    async issuePreview(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      // Avant toute lecture : la même réponse pour tous, qu'un élément existe ou non.
      if (contentUrl === undefined) throw new PreviewUnavailableError('disabled');
      return db.withTenant(id, async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, reading(versionId)));
        // Même ordre de verrous que le téléchargement : le fichier d'abord.
        const current = await tickets.currentBlob(tx, node.nodeId);
        const blobId =
          versionId === undefined ? current : (await versionOf(tx, node, versionId)).blobId;
        if (blobId === null) throw new NotFoundError();
        const facts = await scans.previewFactsOf(tx, blobId);
        if (facts === null) throw new NotFoundError();
        const kind = previewKind(facts);
        if (kind === 'format' || kind === 'too-large') throw new PreviewUnavailableError(kind);
        if (!isPreviewKind(kind)) {
          throw new ScanBlockedError(kind, facts.scan.reason);
        }
        await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'preview');
        const ticket = newTicket(id);
        const expiresAt = await tickets.insertTicket(tx, id, {
          hash: ticketHash(ticket),
          userId: a.userId,
          nodeId: node.nodeId,
          blobId,
          ttlSeconds: PREVIEW_TICKET_TTL_SECONDS,
          purpose: 'preview',
        });
        await countIssued(tx, id, `previews_${kind}`);
        // Le ticket dans le fragment : jamais envoyé à un serveur, donc dans aucun journal.
        return {
          kind,
          url: `${contentUrl}/v/${kind}.html#t=${ticket}`,
          expiresAt: expiresAt.toISOString(),
        };
      });
    },

    async openPreview(ticket, range, opts = {}) {
      const id = tenantOfSecret(ticket);
      if (id === null) return null;
      const guard = opts.guard ?? (<T>(check: () => Promise<T>) => check());
      const check = () =>
        db.withTenant(id, async (tx) => {
          const use = await tickets.useTicket(
            tx,
            ticketHash(ticket),
            PREVIEW_TICKET_MAX_USES,
            'preview',
          );
          if (use === null || !(await identity.isActive(id, use.userId))) return null;
          const target = await ticketContent(tx, id, use);
          if (target === null) return null;
          const { node, content } = target;
          // Statut, type et limites relus sur le contenu du ticket, jamais sur le contenu courant.
          const facts = await scans.previewFactsOf(tx, content.blobId);
          if (facts === null || facts.mediaType === null) return null;
          const kind = previewKind(facts);
          if (!isPreviewKind(kind)) return null;
          await requireServable(
            tx,
            { blobId: content.blobId, fileOwnerId: node.ownerId },
            use.userId,
            'preview',
          );
          // Dans la transaction : un refus annule le décompte du ticket.
          opts.admit?.(`${id}:${use.userId}`);
          return { ...content, mediaType: facts.mediaType };
        });
      let found;
      try {
        found = await guard(check);
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
      if (found === null) return null;
      const response = await serve(
        id,
        found,
        { ...opts, ...(range === undefined ? {} : { range }) },
        {
          ...PREVIEW_SECURITY_HEADERS,
          'content-type': found.mediaType,
          'content-disposition': 'inline',
        },
      );
      return { ...response, mediaType: found.mediaType };
    },

    async release(tenantId, actor, nodeId, versionId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'viewer'));
        if (node.kind !== 'file') throw new NotFoundError();
        const blobId =
          versionId === undefined
            ? await tickets.currentBlob(tx, node.nodeId)
            : (await versionOf(tx, node, versionId)).blobId;
        if (blobId === null) throw new NotFoundError();
        const state = await scans.releaseStateOf(tx, blobId);
        if (state === null) throw new NotFoundError();
        // Le déposant seul libère : un autre membre voit le fichier, pas la libération (D-90, C2).
        const depositor = state.depositorId ?? node.ownerId;
        if (depositor !== a.userId) throw new NotFoundError();
        // Un infected se libère par l'administration seulement (`core admin drive release`) ; `too_large` n'a rien
        // à libérer (déjà téléchargeable par son déposant).
        if (state.status !== 'unscannable' || state.reason === 'too_large') {
          throw new NotReleasableError();
        }
        if (!state.released && !(await scans.markReleased(tx, blobId, a.userId, state))) {
          // Un verdict est tombé entre la lecture et l'écriture : l'appelant relit l'état.
          throw new NotReleasableError();
        }
        return {
          node: await toOneNode(tx, id, head(await repo.chain(tx, node.nodeId)), a),
          blobId,
        };
      });
    },

    async openDownload(ticket, opts) {
      const id = tenantOfSecret(ticket);
      if (id === null) return null;
      let found;
      try {
        found = await db.withTenant(id, async (tx) => {
          const use = await tickets.useTicket(tx, ticketHash(ticket), MAX_TICKET_USES, 'download');
          if (use === null || !(await identity.isActive(id, use.userId))) return null;
          // Contenu remplacé depuis l'émission et absent des versions : le ticket ne vaut plus.
          const target = await ticketContent(tx, id, use);
          if (target === null) return null;
          const { node, content } = target;
          // Statut relu au retrait : un rescan peut avoir trouvé une menace depuis l'émission (404, D-90).
          const refused = await scanRefusal(
            tx,
            { blobId: content.blobId, fileOwnerId: node.ownerId },
            use.userId,
            'download',
          );
          if (refused !== null) return null;
          return { name: node.name, ...content };
        });
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
      if (found === null) return null;
      return serve(id, found, opts, DOWNLOAD_SECURITY_HEADERS, {
        'content-disposition': contentDisposition(found.name),
      });
    },
  };
  return api;
}

/** Droit qu'il faut pour lire le contenu courant, ou une version. */
const reading = (versionId: string | undefined) => (versionId === undefined ? 'viewer' : 'editor');

const kindOf = (n: NodeRow): 'folder' | 'file' => (n.kind === 'file' ? 'file' : 'folder');
