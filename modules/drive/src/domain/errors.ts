// Erreurs du module drive. Chacune correspond à un type de problème RFC 9457 (tâche 6).
import type { ScanReason, ScanRefusal } from './scan.ts';
import { MAX_DEPTH } from './tree.ts';

/** Élément inexistant, d'un autre tenant, sans droit, ou masqué par la corbeille : même refus (D-43). */
export class NotFoundError extends Error {
  constructor() {
    super('Élément introuvable');
    this.name = 'NotFoundError';
  }
}

/**
 * Le contenu vient d'être effacé, remplacé par un enregistrement : relire le fichier donne le nouveau. 404 si personne
 * ne relit.
 */
export class ContentGoneError extends NotFoundError {
  constructor() {
    super();
    this.name = 'ContentGoneError';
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

/**
 * Déplacement vers l'arbre d'une autre personne, ou hors du dossier partagé par qui n'en est pas propriétaire : il
 * changerait de propriétaire, ou quitterait le partage (D-122, P2 et P5). Une copie reste possible.
 */
export class MoveOutOfShareError extends Error {
  constructor() {
    super('Déplacement refusé : une copie seulement hors du dossier partagé');
    this.name = 'MoveOutOfShareError';
  }
}

/** Ni un membre actif, autre que le propriétaire, ni un groupe de l'espace. */
export class UnknownSubjectError extends Error {
  constructor() {
    super('Membre ou groupe introuvable');
    this.name = 'UnknownSubjectError';
  }
}

/** Trop de personnes ou de groupes sur un même élément. */
export class ShareLimitError extends Error {
  constructor() {
    super('Trop de partages sur cet élément');
    this.name = 'ShareLimitError';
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

/** Cette personne a envoyé son volume des dernières 24 heures (D-119). */
export class DailyVolumeError extends Error {
  constructor() {
    super('Volume envoyé en 24 heures atteint');
    this.name = 'DailyVolumeError';
  }
}

/** Le tenant a autant de dossiers et de fichiers que son offre le permet (D-119). */
export class TooManyNodesError extends Error {
  constructor() {
    super("Nombre maximal d'éléments atteint");
    this.name = 'TooManyNodesError';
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

/** Un fichier ouvert dans l'éditeur ne va pas à la corbeille et ne se restaure pas (D-87). */
export class FileInUseError extends Error {
  constructor() {
    super("Un fichier est ouvert dans l'éditeur");
    this.name = 'FileInUseError';
  }
}

/** Format hors de la liste, contenu qui n'est pas celui du format, ou fichier trop gros pour l'éditeur. */
export class NotEditableError extends Error {
  constructor() {
    super("Ce fichier ne s'ouvre pas dans l'éditeur");
    this.name = 'NotEditableError';
  }
}

/**
 * L'enregistrement remplacerait sans trace le travail d'une autre session, ou un enregistrement plus
 * récent : refusé, l'utilisateur garde sa copie et rouvre le fichier (D-87).
 */
export class StaleSessionError extends Error {
  constructor() {
    super("Le fichier a changé depuis l'ouverture de cette session d'édition");
    this.name = 'StaleSessionError';
  }
}

/** Quelqu'un modifie déjà ce texte (D-129) ; `holderId` nul s'il est ouvert dans un autre éditeur. */
export class TextInUseError extends Error {
  readonly holderId: string | null;

  constructor(holderId: string | null) {
    super('Ce texte est en cours de modification');
    this.name = 'TextInUseError';
    this.holderId = holderId;
  }
}

/** Le fichier n'a plus le contenu d'où part cette modification : l'enregistrer effacerait le travail d'un autre. */
export class TextChangedError extends Error {
  /** Contenu courant, si c'est cette séance qui l'a écrit : la réponse d'un enregistrement s'est perdue. */
  readonly writtenId: string | null;

  constructor(writtenId: string | null = null) {
    super('Le fichier a changé depuis sa lecture');
    this.name = 'TextChangedError';
    this.writtenId = writtenId;
  }
}

/**
 * Révocation d'incident incomplète : des tenants gardent peut-être des jetons et des verrous d'édition.
 * `cause` : premier échec.
 */
export class RevocationIncompleteError extends Error {
  readonly remaining: readonly string[];
  /** Ce qui a été révoqué dans les autres tenants. */
  readonly revoked: { tokens: number; locks: number };

  constructor(
    remaining: readonly string[],
    revoked: { tokens: number; locks: number },
    cause: unknown,
  ) {
    super(`Révocation incomplète : ${String(remaining.length)} tenant(s) en échec`, { cause });
    this.name = 'RevocationIncompleteError';
    this.remaining = remaining;
    this.revoked = revoked;
  }
}

/**
 * Le statut d'analyse du contenu interdit cet usage (D-90). `reason` : raison d'un contenu inanalysable. Ne dit
 * jamais ni nom de fichier ni nom de signature.
 */
export class ScanBlockedError extends Error {
  readonly refusal: ScanRefusal;
  readonly reason: ScanReason | null;

  constructor(refusal: ScanRefusal, reason: ScanReason | null) {
    super(`Contenu refusé par son statut d'analyse (${refusal})`);
    this.name = 'ScanBlockedError';
    this.refusal = refusal;
    this.reason = reason;
  }
}

/** Ce contenu n'a rien à libérer : sain, en attente, trop gros pour l'analyse ou infecté (libération par l'administration). */
export class NotReleasableError extends Error {
  constructor() {
    super('Ce contenu ne peut pas être libéré');
    this.name = 'NotReleasableError';
  }
}

/** Contenu sain sans aperçu : format hors de la liste, ou trop gros (D-94). */
export class PreviewUnavailableError extends Error {
  readonly reason: 'disabled' | 'format' | 'too-large';
  constructor(reason: 'disabled' | 'format' | 'too-large') {
    super('aperçu non disponible');
    this.name = 'PreviewUnavailableError';
    this.reason = reason;
  }
}

/** Lecture d'une vue interrompue : elle dépassait la durée permise (D-102). */
export class ViewTimeoutError extends Error {
  constructor() {
    super('Lecture trop longue');
    this.name = 'ViewTimeoutError';
  }
}

/** L'utilisateur a déjà le nombre maximal de favoris (D-102). */
export class FavoriteLimitError extends Error {
  constructor() {
    super('Trop de favoris');
    this.name = 'FavoriteLimitError';
  }
}

/** Archive au-delà de ses limites : nombre d'éléments, octets, ou dossiers d'origine trop nombreux. */
export class ArchiveTooLargeError extends Error {
  constructor() {
    super('Archive trop grosse');
    this.name = 'ArchiveTooLargeError';
  }
}

/** Trop de compressions et d'extractions en attente pour cette personne. */
export class TooManyJobsError extends Error {
  constructor() {
    super('Trop de travaux en attente');
    this.name = 'TooManyJobsError';
  }
}

/** Aucun des éléments d'une archive ne peut être repris. */
export class NothingLeftError extends Error {
  constructor() {
    super('Rien à reprendre');
    this.name = 'NothingLeftError';
  }
}

/** Un contenu a changé pendant qu'un travail le lisait, ou depuis (D-113). */
export class ContentChangedError extends Error {
  constructor() {
    super('Le contenu a changé pendant le travail');
    this.name = 'ContentChangedError';
  }
}

/** Ce format n'a pas de mot de passe à lui (D-115) : reste le ZIP. */
export class NotProtectableError extends Error {
  constructor() {
    super('Ce format de fichier ne porte pas de mot de passe');
    this.name = 'NotProtectableError';
  }
}
