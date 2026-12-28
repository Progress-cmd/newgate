// Édition Office (D-84 à D-87) : jetons d'édition, verrous et enregistrement atomique. Les routes WOPI
// (http/) s'appuient sur OfficeApi ; Collabora ne lit et n'écrit un fichier qu'à travers elle.
//
// Ordre de verrouillage, commun à tout le module :
//   1. l'arbre du fichier (mutate, verrou consultatif) : lock, unlock, save, trash, restoreVersion,
//      emptyTrash et les déplacements passent l'un après l'autre ;
//   2. edit_tokens (holdToken) ;
//   3. uploads, blobs, usage ;
//   4. nodes, versions (replaceContent) ;
//   5. edit_tokens et edit_locks, en écriture.
// Les lignes d'autres arbres ne sont jamais attendues (deleteExpired : skip locked). Une révocation
// prend edit_tokens en entier, puis edit_locks : même ordre.
import { createHash, randomBytes } from 'node:crypto';
import { type ModuleDatabase, newId, parseTenantId, type TenantId } from '@newgate/platform';
import { z } from 'zod';
import {
  FileTooLargeError,
  NotEditableError,
  ContentGoneError,
  NotFoundError,
  RevocationIncompleteError,
  StaleSessionError,
} from '../domain/errors.ts';
import { normalizeName } from '../domain/names.ts';
import {
  EDITABLE_FORMATS,
  type EditableFormats,
  extensionOf,
  hasZipSignature,
  MAX_EDITABLE_BYTES,
  replacement,
  ZIP_SIGNATURE_BYTES,
} from '../domain/office.ts';
import * as editing from '../infra/edit-sessions.ts';
import type { OfficeDiscovery } from '../infra/office/discovery.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, BlobNotFoundError } from '../infra/s3/blob-storage.ts';
import * as uploads from '../infra/uploads.ts';
import * as versions from '../infra/versions.ts';
import { blankTemplate, DOCUMENT_KINDS, type DocumentKind } from '../office/templates.ts';
import {
  createDriveAccess,
  discardLater,
  type DriveActor,
  type DriveDeps,
  head,
  parseActor,
  tenantOfSecret,
} from './access.ts';
import { requireScanAccess, requireServable } from './scan-access.ts';
import { createDriveFiles, type DriveNode } from './drive.ts';

/** Durée d'un jeton d'édition : une journée de travail (D-86). */
export const EDIT_TOKEN_TTL_SECONDS = 28_800;
/** Durée d'un verrou, prolongée par l'éditeur (D-87). */
export const LOCK_TTL_SECONDS = 1_800;

/** Session d'édition, rendue par resolve pour une seule demande : ne pas la garder. */
export interface OfficeSession {
  tenantId: TenantId;
  userId: string;
  nodeId: string;
  canWrite: boolean;
  /** Empreinte du jeton (SHA-256, hexadécimal), jamais le jeton. */
  tokenHash: string;
}

/** `currentLock` : verrou en place, vide s'il n'y en a pas. */
export type LockResult = { ok: true } | { ok: false; currentLock: string };

/** Contenu écrit et sa date (celle que rend `info`), ou verrou en place. */
export type SaveResult =
  { ok: true; blobId: string; at: string } | { ok: false; currentLock: string };

export interface OfficeFile {
  name: string;
  sizeBytes: number;
  sha256: string;
  blobId: string;
  ownerId: string;
  /** Date à laquelle ce contenu est devenu courant. */
  at: string;
}

export interface OfficeApi {
  /**
   * Crée un document vierge dans un dossier modifiable. L'extension du format est ajoutée au nom si
   * elle manque (la longueur maximale s'applique au nom complété). Passe par le chemin d'un envoi :
   * mêmes droits, mêmes noms, même quota ; en cas de refus, rien ne reste dans S3.
   */
  create(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    input: { kind: DocumentKind; name: string },
  ): Promise<DriveNode>;
  /**
   * Ouvre un fichier modifiable dans l'éditeur. Le jeton n'est rendu qu'ici et ne figure jamais dans
   * `action` : la page le remet par formulaire (D-86). `lockedUntil` (ISO 8601) : fin du verrou vivant
   * du fichier, absent s'il n'y en a pas ; après un arrêt brutal de l'éditeur, il explique une
   * ouverture en lecture seule. Rendu à qui peut ouvrir le fichier, comme le reste.
   */
  open(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
  ): Promise<{
    action: string;
    accessToken: string;
    expiresAt: string;
    lockedUntil?: string;
    /** Le dernier enregistrement sous le verrou vivant a été refusé (O6). */
    refusedSave?: true;
  }>;
  /**
   * Revérifie jeton, compte actif, fichier vivant et droit. null : 404, sans distinction. Un jeton
   * d'écriture dont le droit a été réduit à la lecture est refusé.
   */
  resolve(token: string, nodeId: string): Promise<OfficeSession | null>;
  /**
   * Cette personne peut rester dans le document ouvert : compte actif et droit de la session toujours là. Ni un jeton
   * expiré ni la corbeille ne la font sortir : son texte serait perdu, alors qu'elle a encore le droit de le lire.
   */
  mayStay(s: OfficeSession): Promise<boolean>;
  info(s: OfficeSession): Promise<OfficeFile>;
  read(
    s: OfficeSession,
  ): Promise<{ body: ReadableStream<Uint8Array>; sizeBytes: number; blobId: string }>;
  /**
   * Pose le verrou, ou le prolonge s'il porte déjà cet identifiant. Avec `oldLockId`, remplace ce
   * verrou-là ; le nouveau repart non archivé.
   */
  lock(s: OfficeSession, lockId: string, oldLockId?: string): Promise<LockResult>;
  refreshLock(s: OfficeSession, lockId: string): Promise<LockResult>;
  unlock(s: OfficeSession, lockId: string): Promise<LockResult>;
  /** Verrou en place, vide s'il n'y en a pas. */
  getLock(s: OfficeSession): Promise<string>;
  /**
   * Remplace le contenu du fichier, une fois le nouveau entier dans S3. `lockId` vide : sans verrou,
   * admis seulement si le contenu courant est vide. En cas de refus ou d'échec, le contenu courant est
   * intact et rien ne reste du nouveau ; le corps peut alors ne pas avoir été lu.
   *
   * `signal` : demande abandonnée par l'éditeur, qui en a peut-être déjà renvoyé une plus récente. Une
   * fois le numéro d'ordre pris, il ne compte plus : c'est ce numéro qui protège la plus récente.
   */
  save(
    s: OfficeSession,
    lockId: string,
    body: ReadableStream<Uint8Array>,
    size: number,
    signal?: AbortSignal,
  ): Promise<SaveResult>;
  /**
   * Note sur le verrou que `core` a refusé un enregistrement, pour qui ouvrira le document (O6). `order` : numéro pris à
   * son arrivée ; un contenu écrit depuis rend ce refus sans objet.
   */
  noteRefusal(s: OfficeSession, lockId: string, order: string): Promise<void>;
  /** Numéro d'ordre d'un enregistrement qui arrive, pour `noteRefusal`. */
  startSave(s: OfficeSession): Promise<string>;
}

export interface OfficeRevocation {
  /**
   * Supprime tous les jetons et verrous d'édition, d'un tenant ou de tous (incident). Un tenant en
   * échec n'arrête pas les suivants : RevocationIncompleteError donne à la fin ceux qui restent.
   */
  revokeAll(tenantId?: TenantId): Promise<{ tokens: number; locks: number }>;
}

const lockIdSchema = z.string().min(1).max(1024);
const createSchema = z.object({ kind: z.enum(DOCUMENT_KINDS), name: z.string() }).strict();

/** Le nom, avec l'extension du format s'il ne la porte pas déjà (casse ignorée, nom non vide devant). */
function withExtension(name: string, extension: string): string {
  const suffix = `.${extension}`;
  const done = name.length > suffix.length && name.slice(-suffix.length).toLowerCase() === suffix;
  return done ? name : `${name}${suffix}`;
}

const sha256 = (token: string): Buffer => createHash('sha256').update(token).digest();
const hashOf = (s: OfficeSession): Buffer => Buffer.from(s.tokenHash, 'hex');

/** Conflit avec le verrou en place, ou null si l'enregistrement est admis. */
function lockConflict(
  held: editing.EditLock | null,
  lockId: string,
  currentSize: number,
): { ok: false; currentLock: string } | null {
  // Règle WOPI : sans verrou, seul un fichier vide peut recevoir un contenu.
  if (held === null) return currentSize === 0 ? null : { ok: false, currentLock: '' };
  return held.lockId === lockId ? null : { ok: false, currentLock: held.lockId };
}

const singleChunk = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

/** Le même flux, une fois sa signature ZIP vérifiée. Lève NotEditableError sinon. */
async function requireZip(body: ReadableStream<Uint8Array>): Promise<ReadableStream<Uint8Array>> {
  const reader = body.getReader();
  const read: Uint8Array[] = [];
  let start = Buffer.alloc(0);
  while (start.length < ZIP_SIGNATURE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    read.push(value);
    start = Buffer.concat([start, value.subarray(0, ZIP_SIGNATURE_BYTES)]);
  }
  if (!hasZipSignature(start)) {
    await reader.cancel().catch(() => undefined);
    throw new NotEditableError();
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const value = read.shift() ?? (await reader.read()).value;
      if (value === undefined) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

export function createOfficeModule(
  deps: DriveDeps & {
    discovery: Pick<OfficeDiscovery, 'editPath'>;
    /** Origine publique de l'éditeur, vue par le navigateur. */
    editorUrl: string;
    /** Adresse de l'hôte WOPI (core) vue par l'éditeur, sur le réseau interne. */
    wopiUrl: string;
    /** Formats admis ; à ne changer que dans les tests (validateur WOPI), jamais par configuration. */
    formats?: EditableFormats;
  },
): OfficeApi {
  const { db, identity, storage, discovery, formats = EDITABLE_FORMATS } = deps;
  const editorUrl = deps.editorUrl.replace(/\/+$/, '');
  const wopiUrl = deps.wopiUrl.replace(/\/+$/, '');
  const { limits, claimSpace, abandon, may, authorize, mutate } = createDriveAccess(deps);
  const files = createDriveFiles(deps, 'template');

  type Tx = Parameters<typeof authorize>[0];

  /** Fichier de la session, si elle y a encore droit ; sinon 404. */
  async function fileOf(
    tx: Tx,
    s: Pick<OfficeSession, 'tenantId' | 'userId' | 'nodeId'>,
    permission: 'viewer' | 'editor',
  ): Promise<NodeRow> {
    if (!(await identity.isActive(s.tenantId, s.userId))) throw new NotFoundError();
    const node = head(await authorize(tx, s.tenantId, { userId: s.userId }, s.nodeId, permission));
    if (node.kind !== 'file') throw new NotFoundError();
    return node;
  }

  const writableFile = (tx: Tx, s: OfficeSession): Promise<NodeRow> => {
    if (!s.canWrite) throw new NotFoundError();
    return fileOf(tx, s, 'editor');
  };

  /** Jeton de la session, gardé jusqu'à la fin de la transaction ; 404 s'il ne vaut plus. */
  async function liveToken(tx: Tx, s: OfficeSession): Promise<editing.EditToken> {
    const token = await editing.holdToken(tx, hashOf(s));
    if (token === null || !token.canWrite || token.nodeId !== s.nodeId) throw new NotFoundError();
    return token;
  }

  /** Opération sur le verrou : droit, fichier et jeton revérifiés, sous le verrou de l'arbre. */
  async function withLock(
    s: OfficeSession,
    fn: (tx: Tx, held: editing.EditLock | null) => Promise<LockResult>,
  ): Promise<LockResult> {
    const session = { ...s, tenantId: parseTenantId(s.tenantId) };
    return mutate(session.tenantId, [s.nodeId], async (tx) => {
      await writableFile(tx, session);
      await liveToken(tx, session);
      return fn(tx, await editing.liveLock(tx, s.nodeId));
    });
  }

  const conflict = (held: editing.EditLock | null): LockResult => ({
    ok: false,
    currentLock: held?.lockId ?? '',
  });

  /** Fichier d'un format et d'une taille modifiables (signature non comprise). */
  function editableFormat(node: NodeRow): { ext: string; zip: boolean } {
    const ext = extensionOf(node.name);
    const format = formats.get(ext);
    if (node.kind !== 'file' || format === undefined || node.sizeBytes > MAX_EDITABLE_BYTES) {
      throw new NotEditableError();
    }
    return { ext, zip: format.zip };
  }

  /** Les premiers octets du contenu enregistré sont ceux d'une archive ZIP. */
  async function storedZip(
    tenantId: TenantId,
    content: { blobId: string; sizeBytes: number },
  ): Promise<boolean> {
    if (content.sizeBytes < ZIP_SIGNATURE_BYTES) return false;
    const { body } = await storage.get(blobKey(tenantId, content.blobId), {
      start: 0,
      end: ZIP_SIGNATURE_BYTES - 1,
    });
    return hasZipSignature(new Uint8Array(await new Response(body).arrayBuffer()));
  }

  async function contentOf(tx: Tx, nodeId: string) {
    const content = await versions.currentContent(tx, nodeId);
    if (content === null) throw new NotFoundError();
    return content;
  }

  /**
   * Lit en base le contenu courant, puis S3. Un enregistrement peut remplacer ce contenu en cours de route et le faire
   * effacer, de la base ou de S3 : on relit alors la base, une seule fois.
   */
  async function withStored<C, R>(
    current: () => Promise<C>,
    fetch: (content: C) => Promise<R>,
  ): Promise<R> {
    try {
      return await fetch(await current());
    } catch (error) {
      if (!(error instanceof BlobNotFoundError || error instanceof ContentGoneError)) throw error;
      return fetch(await current());
    }
  }

  return {
    async create(tenantId, actor, parentId, input) {
      const { kind, name } = createSchema.parse(input);
      const template = await blankTemplate(kind);
      // Les règles du nom saisi d'abord : « fin. » ne devient pas « fin..docx ».
      const full = withExtension(normalizeName(name).name, template.extension);
      const { uploadId } = await files.startUpload(tenantId, actor, {
        parentId,
        name: full,
        sizeBytes: template.bytes.length,
      });
      // receiveUpload se charge de tout défaire en cas d'échec (réserve, objet S3).
      return files.receiveUpload(tenantId, actor, uploadId, singleChunk(template.bytes));
    },

    async open(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const ext = await withStored(
        () =>
          db.withTenant(id, async (tx) => {
            const node = head(await authorize(tx, id, a, nodeId, 'viewer'));
            const format = editableFormat(node);
            const content = await contentOf(tx, node.nodeId);
            // Statut du contenu qui serait ouvert (D-90) : le refus est dit, le droit est déjà établi.
            await requireScanAccess(
              tx,
              { blobId: content.blobId, fileOwnerId: node.ownerId },
              a.userId,
              'edit',
            );
            return { ...format, content };
          }),
        async (file) => {
          if (file.zip && !(await storedZip(id, file.content))) throw new NotEditableError();
          return file.ext;
        },
      );
      const path = await discovery.editPath(ext);
      if (path === null) throw new NotEditableError();
      const accessToken = `${id}.${randomBytes(32).toString('base64url')}`;
      const opened = await mutate(id, [nodeId], async (tx) => {
        const c = await authorize(tx, id, a, nodeId, 'viewer');
        // Identifiant de la base : celui reçu peut différer par la casse, et resolve compare.
        const node = head(c);
        // Le contenu a pu changer pendant la lecture de S3 : le statut est relu sur le contenu d'ici.
        await requireScanAccess(
          tx,
          { blobId: (await contentOf(tx, node.nodeId)).blobId, fileOwnerId: node.ownerId },
          a.userId,
          'edit',
        );
        await editing.deleteExpired(tx);
        const canWrite = await may(id, a, 'editor', c);
        const expiresAt = await editing.insertToken(tx, id, {
          hash: sha256(accessToken),
          userId: a.userId,
          nodeId: node.nodeId,
          canWrite,
          ttlSeconds: EDIT_TOKEN_TTL_SECONDS,
        });
        return {
          nodeId: node.nodeId,
          expiresAt,
          lockedUntil: await editing.liveLockEnd(tx, node.nodeId),
          // Qui ne peut que lire n'a rien à enregistrer.
          refused: canWrite && ((await editing.liveLock(tx, node.nodeId))?.refused ?? false),
        };
      });
      const source = encodeURIComponent(`${wopiUrl}/wopi/files/${opened.nodeId}`);
      return {
        action: `${editorUrl}${path}${path.includes('?') ? '&' : '?'}WOPISrc=${source}`,
        accessToken,
        expiresAt: opened.expiresAt.toISOString(),
        ...(opened.lockedUntil === null ? {} : { lockedUntil: opened.lockedUntil.toISOString() }),
        ...(opened.refused ? { refusedSave: true as const } : {}),
      };
    },

    async resolve(token, nodeId) {
      const tenantId = tenantOfSecret(token);
      if (tenantId === null) return null;
      const hash = sha256(token);
      try {
        return await db.withTenant(tenantId, async (tx) => {
          const found = await editing.findToken(tx, hash);
          if (found === null || found.nodeId !== nodeId) return null;
          const { userId, canWrite } = found;
          await fileOf(tx, { tenantId, userId, nodeId }, canWrite ? 'editor' : 'viewer');
          return { tenantId, userId, nodeId, canWrite, tokenHash: hash.toString('hex') };
        });
      } catch (error) {
        if (error instanceof NotFoundError) return null;
        throw error;
      }
    },

    async mayStay({ tenantId, userId, nodeId, canWrite }) {
      return db.withTenant(tenantId, async (tx) => {
        if (!(await identity.isActive(tenantId, userId))) return false;
        try {
          await authorize(tx, tenantId, { userId }, nodeId, canWrite ? 'editor' : 'viewer', {
            trashed: true,
          });
          return true;
        } catch (error) {
          if (error instanceof NotFoundError) return false;
          throw error;
        }
      });
    },

    async info(s) {
      return db.withTenant(s.tenantId, async (tx) => {
        const node = await fileOf(tx, s, 'viewer');
        const { blobId, sizeBytes, sha256: digest, at } = await contentOf(tx, node.nodeId);
        await requireServable(tx, { blobId, fileOwnerId: node.ownerId }, s.userId, 'edit');
        return {
          name: node.name,
          sizeBytes,
          sha256: digest,
          blobId,
          ownerId: node.ownerId,
          at: at.toISOString(),
        };
      });
    },

    async read(s) {
      return withStored(
        () =>
          db.withTenant(s.tenantId, async (tx) => {
            const node = await fileOf(tx, s, 'viewer');
            const content = await contentOf(tx, node.nodeId);
            await requireServable(
              tx,
              { blobId: content.blobId, fileOwnerId: node.ownerId },
              s.userId,
              'edit',
            );
            return content;
          }),
        async ({ blobId, sizeBytes }) => {
          const { body } = await storage.get(blobKey(s.tenantId, blobId));
          return { body, sizeBytes, blobId };
        },
      );
    },

    async lock(s, rawLockId, oldLockId) {
      const lockId = lockIdSchema.parse(rawLockId);
      return withLock(s, async (tx, held) => {
        const free = held === null && oldLockId === undefined;
        if (!free && held?.lockId !== (oldLockId ?? lockId)) return conflict(held);
        // Un verrou expiré puis repris, même sous le même identifiant, repart non archivé.
        const archived = held?.lockId === lockId && held.archived;
        // Le texte refusé, lui, est toujours dans l'éditeur.
        const lock = { lockId, archived, refused: held?.refused ?? false };
        await editing.putLock(tx, s.tenantId, s.nodeId, lock, LOCK_TTL_SECONDS);
        return { ok: true };
      });
    },

    async refreshLock(s, lockId) {
      return withLock(s, async (tx, held) => {
        if (held?.lockId !== lockId) return conflict(held);
        await editing.putLock(tx, s.tenantId, s.nodeId, held, LOCK_TTL_SECONDS);
        return { ok: true };
      });
    },

    async unlock(s, lockId) {
      return withLock(s, async (tx, held) => {
        if (held?.lockId !== lockId) return conflict(held);
        await editing.deleteLock(tx, s.nodeId);
        return { ok: true };
      });
    },

    async getLock(s) {
      return db.withTenant(s.tenantId, async (tx) => {
        await fileOf(tx, s, 'viewer');
        return (await editing.liveLock(tx, s.nodeId))?.lockId ?? '';
      });
    },

    async startSave(s) {
      return db.withTenant(parseTenantId(s.tenantId), (tx) => versions.nextSaveSeq(tx));
    },

    async noteRefusal(s, lockId, order) {
      if (!s.canWrite) return;
      await db.withTenant(parseTenantId(s.tenantId), (tx) =>
        editing.markLockRefused(tx, s.nodeId, lockId, order),
      );
    },

    async save(rawSession, lockId, body, size, signal) {
      signal?.throwIfAborted();
      const id = parseTenantId(rawSession.tenantId);
      const s = { ...rawSession, tenantId: id };
      const bounds = await limits(id);

      // 1. Verrou, jeton et quota ; réserve et numéro d'ordre, sous le verrou de l'arbre.
      const started = await mutate(id, [s.nodeId], async (tx) => {
        const node = await writableFile(tx, s);
        // Avant le verrou : un contenu devenu infecté répond 404, quel que soit le verrou (D-90).
        await requireServable(
          tx,
          { blobId: (await contentOf(tx, node.nodeId)).blobId, fileOwnerId: node.ownerId },
          s.userId,
          'edit',
        );
        const refused = lockConflict(
          await editing.liveLock(tx, node.nodeId),
          lockId,
          node.sizeBytes,
        );
        if (refused !== null) return refused;
        await liveToken(tx, s);
        // Le format a été vérifié à l'ouverture : le fichier a pu être renommé depuis.
        const zip = formats.get(extensionOf(node.name))?.zip ?? true;
        // Un contenu vide n'est jamais une archive ZIP : il n'est admis que pour un format qui n'en
        // exige pas. Aucun de EDITABLE_FORMATS ; le validateur WOPI de Microsoft, lui, en a besoin.
        if (!Number.isSafeInteger(size) || size < (zip ? 1 : 0) || size > MAX_EDITABLE_BYTES) {
          throw new NotEditableError();
        }
        if (size > bounds.maxFile) throw new FileTooLargeError(bounds.maxFile);
        await discardLater(tx, await uploads.releaseExpired(tx));
        // L'éditeur enregistre jusqu'à deux fois le volume du jour : le refuser ferait perdre
        // ce qui vient d'être écrit (D-121).
        const margin = { ...bounds, daily: 2 * bounds.daily };
        await claimSpace(tx, id, s.userId, { bytes: size, nodes: 0 }, margin);
        const uploadId = newId();
        const blobId = newId();
        await uploads.insertEditUpload(tx, id, {
          uploadId,
          userId: s.userId,
          file: node,
          sizeBytes: size,
          blobId,
        });
        // Abandonnée pendant l'attente du verrou : un numéro pris maintenant passerait devant une
        // demande plus récente, déjà enregistrée. La réserve part avec la transaction.
        signal?.throwIfAborted();
        return {
          ok: true as const,
          uploadId,
          blobId,
          zip,
          saveSeq: await versions.nextSaveSeq(tx),
        };
      });
      if (!started.ok) return started;
      const { uploadId, blobId, saveSeq } = started;

      try {
        // 2. Transfert, hors transaction (D-42).
        const content = started.zip ? await requireZip(body) : body;
        const stored = await storage.put(blobKey(id, blobId), content, size);

        // 3. Tout revérifier, puis remplacer le contenu.
        const result = await mutate(id, [s.nodeId], async (tx) => {
          const node = await writableFile(tx, s);
          const held = await editing.liveLock(tx, node.nodeId);
          const refused = lockConflict(held, lockId, node.sizeBytes);
          if (refused !== null) return refused;
          const token = await liveToken(tx, s);
          const current = await contentOf(tx, node.nodeId);
          await requireServable(
            tx,
            { blobId: current.blobId, fileOwnerId: node.ownerId },
            s.userId,
            'edit',
          );
          // Commencé avant l'enregistrement, ou la restauration, qui a écrit le contenu courant.
          if (current.saveSeq !== null && BigInt(current.saveSeq) > BigInt(saveSeq)) {
            throw new StaleSessionError();
          }
          const effect = replacement({
            lockArchived: held?.archived ?? false,
            tokenArchived: token.archived,
            writtenByToken: token.writtenBlobId === current.blobId,
          });
          if (effect === 'refuse') throw new StaleSessionError();
          // Réserve déjà rendue par le nettoyage : l'espace n'est plus compté, on n'écrit rien.
          if ((await uploads.deleteUpload(tx, uploadId)) === null) throw new StaleSessionError();
          await uploads.insertBlob(tx, id, {
            blobId,
            sizeBytes: stored.bytes,
            sha256: stored.sha256,
            origin: 'editor',
            createdBy: s.userId,
          });
          await uploads.release(tx, size, true);
          const archive = effect === 'archive';
          const { orphanBlobIds, at } = await versions.replaceContent(
            tx,
            id,
            node.nodeId,
            { blobId, sizeBytes: stored.bytes, authorId: s.userId, saveSeq },
            { archive },
          );
          await discardLater(tx, orphanBlobIds);
          await editing.recordWrite(tx, hashOf(s), { blobId, archived: archive });
          if (held !== null) await editing.markLockSaved(tx, node.nodeId);
          return { ok: true as const, blobId, at: at.toISOString() };
        });
        if (!result.ok) await abandon(id, uploadId, blobId);
        return result;
      } catch (error) {
        await abandon(id, uploadId, blobId);
        throw error;
      }
    },
  };
}

/**
 * Révocation d'incident, sans S3 ni éditeur : utilisable par une commande d'administration. La RLS
 * interdit au module de connaître les autres tenants : leur liste est injectée.
 */
export function createOfficeRevocation(deps: {
  db: ModuleDatabase;
  listTenants(): Promise<readonly TenantId[]>;
}): OfficeRevocation {
  return {
    async revokeAll(tenantId) {
      const total = { tokens: 0, locks: 0 };
      const remaining: TenantId[] = [];
      let cause: unknown;
      const ids = tenantId === undefined ? await deps.listTenants() : [tenantId];
      for (const id of ids) {
        try {
          const gone = await deps.db.withTenant(parseTenantId(id), (tx) => editing.deleteAll(tx));
          total.tokens += gone.tokens;
          total.locks += gone.locks;
        } catch (error) {
          cause ??= error;
          remaining.push(id);
        }
      }
      if (remaining.length > 0) throw new RevocationIncompleteError(remaining, total, cause);
      return total;
    },
  };
}
