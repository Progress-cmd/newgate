// Modification des fichiers texte (D-129) : lecture, séance d'écriture et enregistrement. Une personne à la fois : la
// séance tient le verrou du fichier, celui de l'édition Office, tant que la page le prolonge.
import { createHash } from 'node:crypto';
import { parseTenantId, type TenantDb, type TenantId } from '@newgate/platform';
import { z } from 'zod';
import {
  FileTooLargeError,
  NotEditableError,
  NotFoundError,
  StaleSessionError,
  TextChangedError,
  TextInUseError,
} from '../domain/errors.ts';
import { normalizeName, withExtension } from '../domain/names.ts';
import { extensionOf } from '../domain/office.ts';
import {
  decodeContent,
  encodeContent,
  encodedSize,
  LINE_ENDINGS,
  MAX_TEXT_BYTES,
  type TextContent,
  type TextFormat,
} from '../domain/text-content.ts';
import { textLockHolder, textLockId } from '../domain/text-lock.ts';
import * as editing from '../infra/edit-sessions.ts';
import { blobKey } from '../infra/s3/blob-storage.ts';
import { type DriveActor, type DriveDeps, head, newTicket, parseActor } from './access.ts';
import { createDriveFiles, type DriveNode } from './drive.ts';
import { createEditAccess, type EditSession, singleChunk } from './edit-access.ts';
import { requireScanAccess, requireServable } from './scan-access.ts';

/** Une séance dure au plus une journée de travail, comme un jeton d'édition Office. */
export const TEXT_SESSION_TTL_SECONDS = 28_800;
/** Le fichier se libère de lui-même quand la page ne prolonge plus son verrou. */
export const TEXT_LOCK_TTL_SECONDS = 120;

export const TEXT_KINDS = ['text', 'markdown'] as const;
export type TextKind = (typeof TEXT_KINDS)[number];
const EXTENSION: Record<TextKind, string> = { text: 'txt', markdown: 'md' };

/** Qui modifie le fichier ; `userId` nul s'il est ouvert dans un autre éditeur. */
export interface TextHolder {
  userId: string | null;
}

export interface TextFile extends TextContent {
  name: string;
  /** Contenu lu, à rendre à l'enregistrement : on ne remplace que ce qu'on a lu. */
  contentId: string;
  canWrite: boolean;
  heldBy: TextHolder | null;
}

export interface TextApi {
  /** Crée un texte vide dans un dossier modifiable ; l'extension est ajoutée au nom si elle manque. */
  create(
    tenantId: TenantId,
    actor: DriveActor,
    parentId: string,
    input: { kind: TextKind; name: string },
  ): Promise<DriveNode>;
  read(tenantId: TenantId, actor: DriveActor, nodeId: string): Promise<TextFile>;
  /**
   * Commence à écrire. Lève TextInUseError si quelqu'un écrit déjà ; `take` reprend la main sur sa propre séance,
   * ouverte ailleurs, jamais sur celle d'une autre personne. `contentId` : contenu courant ; s'il n'est pas celui qui a
   * été lu, le texte est à relire. `session` n'est rendue qu'ici.
   */
  begin(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    opts?: { take?: boolean },
  ): Promise<{ session: string; expiresAt: string; contentId: string }>;
  /**
   * Garde le fichier, ou le reprend s'il est libre. `contentId` : contenu courant ; s'il n'est pas celui que la page
   * connaît, quelqu'un a écrit entre-temps et le texte est à relire.
   */
  renew(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    session: string,
  ): Promise<{ contentId: string }>;
  /**
   * Remplace le texte, seulement si le contenu courant est encore `contentId` (sinon TextChangedError). Le premier
   * enregistrement d'une séance garde l'ancien contenu comme version, les suivants non.
   */
  save(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    session: string,
    input: { contentId: string; text: string; format: TextFormat },
  ): Promise<{ contentId: string; at: string }>;
  /** Fin de la séance. Sans effet si elle ne vaut plus. */
  end(tenantId: TenantId, actor: DriveActor, nodeId: string, session: string): Promise<void>;
}

const createSchema = z.object({ kind: z.enum(TEXT_KINDS), name: z.string() }).strict();
const formatSchema = z.object({ bom: z.boolean(), lineEnding: z.enum(LINE_ENDINGS) });

/** Le préfixe sépare les deux éditeurs : une séance de texte ne vaut rien sur les routes WOPI, ni l'inverse. */
const sessionHash = (session: string): Buffer =>
  createHash('sha256').update(`text:${session}`).digest();

const lockIdOf = (s: EditSession): string => textLockId(s.userId, s.tokenHash);

const holderOf = (held: editing.EditLock): TextHolder => ({
  userId: textLockHolder(held.lockId),
});

export function createTextModule(deps: DriveDeps): TextApi {
  const { db, storage } = deps;
  const { may, authorize, mutate, writableFile, liveToken, contentOf, withStored, saveContent } =
    createEditAccess(deps);
  const files = createDriveFiles(deps, 'template');

  /** Texte d'un contenu. Lève NotEditableError si ce n'en est pas un, FileTooLargeError s'il est trop gros. */
  async function textOf(
    tenantId: TenantId,
    file: { name: string; blobId: string; sizeBytes: number },
  ): Promise<TextContent> {
    if (file.sizeBytes > MAX_TEXT_BYTES) throw new FileTooLargeError(MAX_TEXT_BYTES);
    const { body } = await storage.get(blobKey(tenantId, file.blobId));
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    const content = decodeContent(bytes, extensionOf(file.name));
    if (content === null) throw new NotEditableError();
    return content;
  }

  const fits = (text: string, format: TextFormat): void => {
    if (encodedSize(text, format) > MAX_TEXT_BYTES) throw new FileTooLargeError(MAX_TEXT_BYTES);
  };

  /** Rien ne s'y perd, et il s'enregistrera : un ancien encodage prend plus de place en UTF-8. */
  const writable = ({ damaged, text, format }: TextContent): void => {
    if (damaged) throw new NotEditableError();
    fits(text, format);
  };

  /** La séance, pour la personne qui l'a ouverte seulement ; 404 sinon. */
  async function sessionOf(
    tenantId: TenantId,
    actor: DriveActor,
    nodeId: string,
    session: string,
  ): Promise<EditSession> {
    const id = parseTenantId(tenantId);
    const { userId } = parseActor(actor);
    const hash = sessionHash(session);
    const token = await db.withTenant(id, (tx) => editing.findToken(tx, hash));
    if (token?.nodeId !== nodeId || token.userId !== userId) throw new NotFoundError();
    return {
      tenantId: id,
      userId,
      nodeId,
      canWrite: token.canWrite,
      tokenHash: hash.toString('hex'),
    };
  }

  /** Le verrou est à cette séance, ou libre. */
  function requireOwn(s: EditSession, held: editing.EditLock | null): void {
    if (held !== null && held.lockId !== lockIdOf(s)) {
      throw new TextInUseError(holderOf(held).userId);
    }
  }

  /** Une seule séance par verrou : c'est elle qui sait si elle a déjà gardé une version (`replacement`). */
  const hold = (tx: TenantDb, s: EditSession): Promise<void> =>
    editing.putLock(
      tx,
      s.tenantId,
      s.nodeId,
      { lockId: lockIdOf(s), archived: false, refused: false },
      TEXT_LOCK_TTL_SECONDS,
    );

  return {
    async create(tenantId, actor, parentId, input) {
      const { kind, name } = createSchema.parse(input);
      const full = withExtension(normalizeName(name).name, EXTENSION[kind]);
      const { uploadId } = await files.startUpload(tenantId, actor, {
        parentId,
        name: full,
        sizeBytes: 0,
      });
      return files.receiveUpload(tenantId, actor, uploadId, singleChunk(new Uint8Array()));
    },

    async read(tenantId, actor, nodeId) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      return withStored(
        () =>
          db.withTenant(id, async (tx) => {
            const c = await authorize(tx, id, a, nodeId, 'viewer');
            const node = head(c);
            if (node.kind !== 'file') throw new NotFoundError();
            const { blobId, sizeBytes } = await contentOf(tx, node.nodeId);
            const canWrite = await may(id, a, 'editor', c);
            // Qui peut écrire reprend un texte pendant son analyse ; qui ne peut que lire attend le verdict.
            const use = canWrite ? 'edit' : 'preview';
            await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, use);
            const held = await editing.liveLock(tx, node.nodeId);
            return {
              ...{ name: node.name, blobId, sizeBytes },
              canWrite,
              heldBy: held === null ? null : holderOf(held),
            };
          }),
        async (file) => {
          const { name, blobId: contentId, canWrite, heldBy } = file;
          return { name, contentId, canWrite, heldBy, ...(await textOf(id, file)) };
        },
      );
    },

    async begin(tenantId, actor, nodeId, { take = false } = {}) {
      const id = parseTenantId(tenantId);
      const a = parseActor(actor);
      const requireFree = (held: editing.EditLock | null): void => {
        if (held === null) return;
        const { userId } = holderOf(held);
        if (!take || userId !== a.userId) throw new TextInUseError(userId);
      };
      await withStored(
        () =>
          db.withTenant(id, async (tx) => {
            const node = head(await authorize(tx, id, a, nodeId, 'editor'));
            if (node.kind !== 'file') throw new NotFoundError();
            const { blobId, sizeBytes } = await contentOf(tx, node.nodeId);
            await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'edit');
            requireFree(await editing.liveLock(tx, node.nodeId));
            return { name: node.name, blobId, sizeBytes };
          }),
        async (file) => {
          writable(await textOf(id, file));
        },
      );
      const session = newTicket(id);
      const hash = sessionHash(session);
      return mutate(id, [nodeId], async (tx) => {
        const node = head(await authorize(tx, id, a, nodeId, 'editor'));
        // Le contenu a pu changer depuis : le premier enregistrement vérifie que c'est encore un texte.
        const { blobId } = await contentOf(tx, node.nodeId);
        await requireScanAccess(tx, { blobId, fileOwnerId: node.ownerId }, a.userId, 'edit');
        requireFree(await editing.liveLock(tx, node.nodeId));
        await editing.deleteExpired(tx);
        const expiresAt = await editing.insertToken(tx, id, {
          hash,
          userId: a.userId,
          nodeId: node.nodeId,
          canWrite: true,
          ttlSeconds: TEXT_SESSION_TTL_SECONDS,
        });
        const s = { tenantId: id, userId: a.userId, nodeId: node.nodeId, canWrite: true };
        await hold(tx, { ...s, tokenHash: hash.toString('hex') });
        return { session, expiresAt: expiresAt.toISOString(), contentId: blobId };
      });
    },

    async renew(tenantId, actor, nodeId, session) {
      const s = await sessionOf(tenantId, actor, nodeId, session);
      return mutate(s.tenantId, [nodeId], async (tx) => {
        const node = await writableFile(tx, s);
        await liveToken(tx, s);
        const { blobId } = await contentOf(tx, nodeId);
        await requireServable(tx, { blobId, fileOwnerId: node.ownerId }, s.userId, 'edit');
        requireOwn(s, await editing.liveLock(tx, nodeId));
        await hold(tx, s);
        return { contentId: blobId };
      });
    },

    async save(tenantId, actor, nodeId, session, input) {
      const s = await sessionOf(tenantId, actor, nodeId, session);
      const { contentId, text } = input;
      const format = formatSchema.parse(input.format);
      fits(text, format);
      const bytes = encodeContent(text, format);
      if (bytes === null) throw new NotEditableError();

      // Un contenu que cette séance n'a pas écrit : c'est bien un texte, et rien ne s'y perd.
      await withStored(
        () =>
          db.withTenant(s.tenantId, async (tx) => {
            const node = await writableFile(tx, s);
            const { blobId, sizeBytes } = await contentOf(tx, nodeId);
            await requireServable(tx, { blobId, fileOwnerId: node.ownerId }, s.userId, 'edit');
            requireOwn(s, await editing.liveLock(tx, nodeId));
            const written = (await editing.findToken(tx, sessionHash(session)))?.writtenBlobId;
            if (blobId !== contentId)
              throw new TextChangedError(written === blobId ? blobId : null);
            return { name: node.name, blobId, sizeBytes, known: written === blobId };
          }),
        async (file) => {
          if (!file.known) writable(await textOf(s.tenantId, file));
        },
      );
      try {
        const saved = await saveContent<never>(s, {
          size: bytes.length,
          refusal({ blobId, held }) {
            requireOwn(s, held);
            if (blobId !== contentId) throw new TextChangedError();
            return null;
          },
          foreign: 'archive',
          prepare: () => () => Promise.resolve(singleChunk(bytes)),
          written: (tx) => hold(tx, s),
        });
        return { contentId: saved.blobId, at: saved.at };
      } catch (error) {
        if (error instanceof StaleSessionError) throw new TextChangedError();
        throw error;
      }
    },

    async end(tenantId, actor, nodeId, session) {
      let s: EditSession;
      try {
        s = await sessionOf(tenantId, actor, nodeId, session);
      } catch (error) {
        if (error instanceof NotFoundError) return;
        throw error;
      }
      // Aucun droit à vérifier : on ne rend que ce qu'on tenait.
      await mutate(s.tenantId, [nodeId], async (tx) => {
        await editing.deleteToken(tx, sessionHash(session));
        const held = await editing.liveLock(tx, nodeId);
        if (held?.lockId === lockIdOf(s)) await editing.deleteLock(tx, nodeId);
      });
    },
  };
}
