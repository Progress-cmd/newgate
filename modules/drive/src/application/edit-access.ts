// Ce que partagent les deux éditeurs, Office (D-84 à D-87) et texte (D-129) : session revérifiée à chaque demande, et
// remplacement du contenu une fois le nouveau entier dans S3. Ordre de verrouillage : voir office.ts.
import { newId, parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import {
  ContentGoneError,
  FileTooLargeError,
  NotFoundError,
  StaleSessionError,
} from '../domain/errors.ts';
import { replacement } from '../domain/office.ts';
import * as editing from '../infra/edit-sessions.ts';
import type { NodeRow } from '../infra/repository.ts';
import { blobKey, BlobNotFoundError } from '../infra/s3/blob-storage.ts';
import * as uploads from '../infra/uploads.ts';
import * as versions from '../infra/versions.ts';
import { createDriveAccess, discardLater, type DriveDeps, head } from './access.ts';
import { requireServable } from './scan-access.ts';

/** Session d'édition, rendue pour une seule demande : ne pas la garder. */
export interface EditSession {
  tenantId: TenantId;
  userId: string;
  nodeId: string;
  canWrite: boolean;
  /** Empreinte du jeton (SHA-256, hexadécimal), jamais le jeton. */
  tokenHash: string;
}

type Tx = TenantDb;

/** Le fichier au moment d'écrire, relu sous le verrou de l'arbre. */
export interface WriteTarget {
  node: NodeRow;
  /** Contenu courant. */
  blobId: string;
  held: editing.EditLock | null;
}

export interface ContentWrite<R> {
  size: number;
  /** Demande abandonnée : ne compte plus une fois le numéro d'ordre pris. */
  signal?: AbortSignal;
  /** Refus d'écrire sur ce contenu et ce verrou, rendu ou levé ; demandé avant le transfert, puis de nouveau après. */
  refusal(target: WriteTarget): R | null;
  /** Vérifie que ce fichier peut recevoir ce contenu, et rend de quoi l'ouvrir. */
  prepare(node: NodeRow): () => Promise<ReadableStream<Uint8Array>>;
  /**
   * Le contenu courant n'est pas de cette séance, qui a pourtant déjà écrit : `refuse`, sauf si `refusal` a vérifié que
   * c'est bien celui qu'elle a lu ; il devient alors une version.
   */
  foreign?: 'refuse' | 'archive';
  /** Le contenu vient d'être remplacé, dans la même transaction. */
  written(tx: Tx, target: WriteTarget): Promise<void>;
}

export const singleChunk = (bytes: Uint8Array): ReadableStream<Uint8Array> =>
  new ReadableStream({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });

const hashOf = (s: EditSession): Buffer => Buffer.from(s.tokenHash, 'hex');

export function createEditAccess(deps: DriveDeps) {
  const { identity, storage } = deps;
  const access = createDriveAccess(deps);
  const { limits, claimSpace, abandon, authorize, mutate } = access;

  /** Fichier de la session, si elle y a encore droit ; sinon 404. */
  async function fileOf(
    tx: Tx,
    s: Pick<EditSession, 'tenantId' | 'userId' | 'nodeId'>,
    permission: 'viewer' | 'editor',
  ): Promise<NodeRow> {
    if (!(await identity.isActive(s.tenantId, s.userId))) throw new NotFoundError();
    const node = head(await authorize(tx, s.tenantId, { userId: s.userId }, s.nodeId, permission));
    if (node.kind !== 'file') throw new NotFoundError();
    return node;
  }

  const writableFile = (tx: Tx, s: EditSession): Promise<NodeRow> => {
    if (!s.canWrite) throw new NotFoundError();
    return fileOf(tx, s, 'editor');
  };

  /** Jeton de la session, gardé jusqu'à la fin de la transaction ; 404 s'il ne vaut plus. */
  async function liveToken(tx: Tx, s: EditSession): Promise<editing.EditToken> {
    const token = await editing.holdToken(tx, hashOf(s));
    if (token === null || !token.canWrite || token.nodeId !== s.nodeId) throw new NotFoundError();
    return token;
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

  /** Relit le contenu et le verrou. Un contenu devenu infecté répond 404, quel que soit le verrou (D-90). */
  async function targetOf(tx: Tx, s: EditSession, node: NodeRow) {
    const { blobId, saveSeq } = await contentOf(tx, node.nodeId);
    await requireServable(tx, { blobId, fileOwnerId: node.ownerId }, s.userId, 'edit');
    return { node, blobId, saveSeq, held: await editing.liveLock(tx, node.nodeId) };
  }

  /**
   * Remplace le contenu du fichier. En cas de refus ou d'échec, le contenu courant est intact et rien ne reste du
   * nouveau.
   */
  async function saveContent<R extends { ok: false }>(
    rawSession: EditSession,
    write: ContentWrite<R>,
  ): Promise<{ ok: true; blobId: string; at: string } | R> {
    const { size, signal } = write;
    signal?.throwIfAborted();
    const id = parseTenantId(rawSession.tenantId);
    const s = { ...rawSession, tenantId: id };
    const bounds = await limits(id);

    // 1. Verrou, jeton et quota ; réserve et numéro d'ordre, sous le verrou de l'arbre.
    const started = await mutate(id, [s.nodeId], async (tx) => {
      const node = await writableFile(tx, s);
      const target = await targetOf(tx, s, node);
      const refused = write.refusal(target);
      if (refused !== null) return refused;
      await liveToken(tx, s);
      const open = write.prepare(node);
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
        open,
        saveSeq: await versions.nextSaveSeq(tx),
      };
    });
    if (!('uploadId' in started)) return started;
    const { uploadId, blobId, saveSeq } = started;

    try {
      // 2. Transfert, hors transaction (D-42).
      const stored = await storage.put(blobKey(id, blobId), await started.open(), size);

      // 3. Tout revérifier, puis remplacer le contenu.
      const result = await mutate(id, [s.nodeId], async (tx) => {
        const node = await writableFile(tx, s);
        const target = await targetOf(tx, s, node);
        const refused = write.refusal(target);
        if (refused !== null) return refused;
        const token = await liveToken(tx, s);
        const { held, blobId: currentId, saveSeq: currentSeq } = target;
        // Commencé avant l'enregistrement, ou la restauration, qui a écrit le contenu courant.
        if (currentSeq !== null && BigInt(currentSeq) > BigInt(saveSeq)) {
          throw new StaleSessionError();
        }
        const planned = replacement({
          lockArchived: held?.archived ?? false,
          tokenArchived: token.archived,
          writtenByToken: token.writtenBlobId === currentId,
        });
        const effect = planned === 'refuse' ? (write.foreign ?? 'refuse') : planned;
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
        await write.written(tx, target);
        return { ok: true as const, blobId, at: at.toISOString() };
      });
      if (!result.ok) await abandon(id, uploadId, blobId);
      return result;
    } catch (error) {
      await abandon(id, uploadId, blobId);
      throw error;
    }
  }

  return { ...access, fileOf, writableFile, liveToken, contentOf, withStored, saveContent };
}
