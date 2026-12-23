// Application de la règle d'accès par statut d'analyse (D-90) : lit l'état du contenu servi, décide par
// `scanAccess`, et traduit le refus. Aucun chemin qui sert un contenu ne décide autrement.
import type { TenantDb } from '@newgate/platform';
import { ContentGoneError, NotFoundError, ScanBlockedError } from '../domain/errors.ts';
import { type ContentUse, scanAccess } from '../domain/scan.ts';
import { scanStateOf } from '../infra/scans.ts';

/**
 * L'acteur est-il le déposant du contenu ? Le déposant est `blobs.created_by` ; pour un contenu d'avant la 1.3
 * (nul), le propriétaire du fichier. Règle unique, aussi pour `scan.mine` côté client.
 */
export const isDepositor = (
  depositorId: string | null,
  fileOwnerId: string,
  actorId: string,
): boolean => actorId === (depositorId ?? fileOwnerId);

/**
 * Le refus de ce contenu pour cet usage, ou null s'il est permis. `ContentGoneError` (404) si le contenu n'existe plus.
 *
 * Le déposant est `blobs.created_by` ; pour un contenu d'avant la 1.3 (nul), le propriétaire du fichier. Le contenu
 * est toujours celui qui est servi (celui du ticket ou de la version), jamais le contenu courant du fichier.
 */
export async function scanRefusal(
  tx: TenantDb,
  content: { blobId: string; fileOwnerId: string },
  actorId: string,
  use: ContentUse,
): Promise<ScanBlockedError | null> {
  const state = await scanStateOf(tx, content.blobId);
  if (state === null) throw new ContentGoneError();
  const verdict = scanAccess(
    state.scan,
    use,
    isDepositor(state.depositorId, content.fileOwnerId, actorId),
  );
  return verdict.ok ? null : new ScanBlockedError(verdict.refusal, state.scan.reason);
}

/** Comme `scanRefusal`, en levant le refus (409 côté API). */
export async function requireScanAccess(
  tx: TenantDb,
  content: { blobId: string; fileOwnerId: string },
  actorId: string,
  use: ContentUse,
): Promise<void> {
  const refusal = await scanRefusal(tx, content, actorId, use);
  if (refusal !== null) throw refusal;
}

/**
 * Au service (retrait d'un ticket, appel de l'éditeur) : le refus ne dit rien, c'est un 404 comme pour un contenu
 * inconnu.
 */
export async function requireServable(
  tx: TenantDb,
  content: { blobId: string; fileOwnerId: string },
  actorId: string,
  use: ContentUse,
): Promise<void> {
  if ((await scanRefusal(tx, content, actorId, use)) !== null) throw new NotFoundError();
}
