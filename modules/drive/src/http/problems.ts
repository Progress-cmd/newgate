// Refus du module drive, en problèmes RFC 9457 (D-35).
import { ProblemError } from '@newgate/platform/http';
import { ZodError } from 'zod';
import {
  ArchiveTooLargeError,
  DailyVolumeError,
  DepthLimitError,
  FavoriteLimitError,
  FileInUseError,
  FileTooLargeError,
  MoveCycleError,
  MoveOutOfShareError,
  NameTakenError,
  NotEditableError,
  NotFoundError,
  NotProtectableError,
  NotReleasableError,
  PreviewUnavailableError,
  QuotaExceededError,
  ScanBlockedError,
  ShareLimitError,
  TextChangedError,
  TooManyJobsError,
  TooManyNodesError,
  TooManyUploadsError,
  UnknownSubjectError,
  UploadNotPendingError,
  UploadSizeMismatchError,
  ViewTimeoutError,
} from '../domain/errors.ts';
import { InvalidNameError } from '../domain/names.ts';
import { OfficeDiscoveryError } from '../infra/office/discovery.ts';

/** Refus métier → problème RFC 9457 (types `/problems/*` du plan de la phase 1.1). */
export function toProblem(error: unknown): unknown {
  const problem = (status: number, slug: string, title: string, detail?: string) =>
    new ProblemError({ status, slug, title, ...(detail === undefined ? {} : { detail }) });
  if (error instanceof NotFoundError) return problem(404, 'not-found', 'Ressource introuvable');
  // Seule la règle est exposée, jamais le nom reçu.
  if (error instanceof InvalidNameError)
    return problem(400, 'invalid-name', 'Nom refusé', error.rule);
  if (error instanceof NameTakenError) return problem(409, 'name-taken', 'Nom déjà pris');
  if (error instanceof MoveCycleError) return problem(409, 'move-cycle', 'Déplacement impossible');
  if (error instanceof MoveOutOfShareError)
    return problem(409, 'move-out-of-share', 'Déplacement hors du partage');
  if (error instanceof UnknownSubjectError)
    return problem(422, 'unknown-member', 'Membre ou groupe introuvable');
  if (error instanceof ShareLimitError) return problem(422, 'share-limit', 'Trop de partages');
  if (error instanceof DepthLimitError) return problem(409, 'depth-limit', 'Profondeur maximale');
  if (error instanceof FileTooLargeError)
    return problem(413, 'file-too-large', 'Fichier trop gros');
  if (error instanceof ArchiveTooLargeError)
    return problem(413, 'archive-too-large', 'Archive trop grosse');
  if (error instanceof QuotaExceededError) {
    return problem(507, 'quota-exceeded', 'Espace de stockage insuffisant');
  }
  if (error instanceof DailyVolumeError) {
    return problem(429, 'daily-upload-limit', 'Volume envoyé en 24 heures atteint');
  }
  if (error instanceof TooManyNodesError) {
    return problem(507, 'too-many-items', "Nombre maximal d'éléments atteint");
  }
  if (error instanceof UploadSizeMismatchError) {
    return problem(400, 'upload-size-mismatch', 'Taille reçue différente de la taille annoncée');
  }
  if (error instanceof UploadNotPendingError) {
    return problem(409, 'upload-not-pending', 'Téléversement déjà en cours');
  }
  if (error instanceof TooManyUploadsError) {
    return problem(429, 'too-many-uploads', 'Trop de téléversements en cours');
  }
  if (error instanceof TooManyJobsError) {
    return problem(429, 'too-many-archive-jobs', 'Trop de travaux en attente');
  }
  if (error instanceof FileInUseError) {
    return problem(409, 'file-in-use', 'Fichier ouvert dans l’éditeur');
  }
  if (error instanceof TextChangedError) {
    return new ProblemError({
      status: 409,
      slug: 'text-changed',
      title: 'Le fichier a changé depuis sa lecture',
      // Écrit par cette séance même : la page peut continuer à partir de là.
      ...(error.writtenId === null ? {} : { extensions: { written: error.writtenId } }),
    });
  }
  if (error instanceof NotEditableError) {
    return problem(422, 'not-editable', 'Fichier non modifiable dans l’éditeur');
  }
  if (error instanceof NotProtectableError) {
    return problem(422, 'not-protectable', 'Format sans mot de passe');
  }
  if (error instanceof ScanBlockedError) {
    switch (error.refusal) {
      case 'file-infected':
        return problem(409, 'file-infected', 'Fichier infecté');
      case 'file-unscannable':
        // Seule la raison (liste fermée) est exposée, en membre d'extension (D-90).
        return new ProblemError({
          status: 409,
          slug: 'file-unscannable',
          title: 'Fichier impossible à analyser',
          ...(error.reason === null ? {} : { extensions: { reason: error.reason } }),
        });
      default:
        return problem(409, 'scan-pending', 'Analyse en cours');
    }
  }
  if (error instanceof NotReleasableError) {
    return problem(409, 'not-releasable', 'Contenu non libérable');
  }
  if (error instanceof PreviewUnavailableError) {
    return new ProblemError({
      status: 422,
      slug: 'preview-unavailable',
      title: 'Aperçu non disponible',
      extensions: { reason: error.reason },
    });
  }
  if (error instanceof FavoriteLimitError) {
    return problem(422, 'favorite-limit', 'Trop de favoris');
  }
  if (error instanceof ViewTimeoutError) return problem(503, 'unavailable', 'Lecture trop longue');
  if (error instanceof OfficeDiscoveryError) {
    return problem(503, 'unavailable', 'Éditeur injoignable');
  }
  if (error instanceof ZodError) return problem(400, 'bad-request', 'Requête invalide');
  return error;
}
