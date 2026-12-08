// Erreurs du module drive. Chacune correspond à un type de problème RFC 9457 (tâche 6).
import { MAX_DEPTH } from './tree.ts';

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

/** Le fichier dépasse le droit d'usage maxFileSizeMb ou le plafond de déploiement (D-47). */
export class FileTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Fichier trop gros (au plus ${String(maxBytes)} octets)`);
    this.name = 'FileTooLargeError';
    this.maxBytes = maxBytes;
  }
}

/** L'espace du tenant ne suffit pas (D-45). */
export class QuotaExceededError extends Error {
  constructor() {
    super('Espace de stockage insuffisant');
    this.name = 'QuotaExceededError';
  }
}

/** Le contenu reçu n'a pas la taille annoncée à l'ouverture de la session (D-42). */
export class UploadSizeMismatchError extends Error {
  constructor() {
    super('Taille reçue différente de la taille annoncée');
    this.name = 'UploadSizeMismatchError';
  }
}

/** La session de téléversement reçoit déjà son contenu. */
export class UploadNotPendingError extends Error {
  constructor() {
    super("La session de téléversement n'attend plus de contenu");
    this.name = 'UploadNotPendingError';
  }
}

/** Trop de sessions de téléversement ouvertes pour cet utilisateur (docs/securite/drive.md, D3). */
export class TooManyUploadsError extends Error {
  constructor() {
    super('Trop de téléversements en cours');
    this.name = 'TooManyUploadsError';
  }
}
