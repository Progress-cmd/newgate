// Statuts d'analyse d'un contenu et règle d'accès qui en découle (D-89, D-90). Pur : sans I/O.

export type ScanStatus = 'pending' | 'clean' | 'infected' | 'unscannable';
export type ScanReason = 'encrypted' | 'bomb' | 'limits' | 'too_large';
/** `protected` : archive chiffrée faite par NewGate à partir de contenus sains (D-114). */
export type BlobOrigin = 'upload' | 'editor' | 'template' | 'protected';

export interface ScanState {
  status: ScanStatus;
  reason: ScanReason | null;
  signature: string | null;
  released: boolean;
  origin: BlobOrigin;
  /** Relu jusqu'au bout par NewGate (D-122) : faux pour un contenu sain d'avant cette lecture. */
  readThrough: boolean;
}

/**
 * `archive` : le contenu part dans une archive ZIP téléchargée, parmi d'autres. `compress` : il entre dans un ZIP
 * gardé dans Fichiers. `extract` : il est ouvert pour en sortir des fichiers, analysés chacun à leur tour (D-113).
 */
export type ContentUse =
  'download' | 'archive' | 'edit' | 'preview' | 'share' | 'compress' | 'extract';
export type ScanRefusal = 'scan-pending' | 'file-infected' | 'file-unscannable';

const REFUSAL: Record<Exclude<ScanStatus, 'clean'>, ScanRefusal> = {
  pending: 'scan-pending',
  infected: 'file-infected',
  unscannable: 'file-unscannable',
};

/** Chiffré par NewGate : illisible pour l'antivirus par construction, et fait de contenus sains (D-114). */
export const isOwnEncryption = (scan: Pick<ScanState, 'status' | 'reason' | 'origin'>): boolean =>
  scan.status === 'unscannable' && scan.reason === 'encrypted' && scan.origin === 'protected';

/**
 * Seule fonction qui décide de ce qu'on peut faire d'un contenu d'après son analyse (D-90) : tout chemin qui sert
 * un contenu l'appelle, à l'émission d'un ticket comme au service, sur le contenu servi (jamais sur le contenu
 * courant du fichier).
 *
 * `actorIsDepositor` : l'acteur est le déposant du contenu (`blobs.created_by`, à défaut le propriétaire du
 * fichier pour un contenu d'avant la 1.3).
 *
 * - `clean` : tout est permis au déposant ; aux autres aussi, une fois relu par NewGate (D-122). D'ici là, c'est une
 *   analyse en attente.
 * - `pending` : téléchargement par le déposant ; édition seulement d'un contenu écrit par l'éditeur ou tiré d'un
 *   modèle ; ni aperçu ni partage.
 * - `unscannable` : `too_large`, téléchargement par le déposant ; les autres raisons, rien tant que le déposant ne
 *   l'a pas libéré, puis téléchargement par lui seul.
 * - `infected` : rien, sauf libération par l'administration, puis téléchargement par le déposant seul.
 * - `archive` suit `download`, sauf pour un `infected` libéré : il se télécharge seul, où l'interface avertit.
 * - `compress` : `clean` seulement, sinon un contenu refusé ressortirait dans un ZIP d'apparence saine.
 * - `extract` : aussi ce que l'antivirus n'a pas pu lire en entier (`too_large`, `encrypted`), par le déposant.
 * Un contenu libéré n'a jamais d'aperçu, d'édition ni de partage.
 */
export function scanAccess(
  scan: ScanState,
  use: ContentUse,
  actorIsDepositor: boolean,
): { ok: true } | { ok: false; refusal: ScanRefusal } {
  const granted = (yes: boolean): { ok: true } | { ok: false; refusal: ScanRefusal } =>
    yes
      ? { ok: true }
      : { ok: false, refusal: REFUSAL[scan.status as Exclude<ScanStatus, 'clean'>] };
  const carried = use === 'download' || use === 'archive';
  switch (scan.status) {
    case 'clean':
      return scan.readThrough || (actorIsDepositor && use !== 'share')
        ? { ok: true }
        : { ok: false, refusal: 'scan-pending' };
    case 'pending':
      if (carried) return granted(actorIsDepositor);
      if (use === 'edit') return granted(scan.origin === 'editor' || scan.origin === 'template');
      return granted(false);
    case 'unscannable':
      if (use === 'extract') {
        const unread = scan.reason === 'too_large' || scan.reason === 'encrypted';
        return granted(unread && actorIsDepositor);
      }
      if (!carried) return granted(false);
      if (scan.reason === 'too_large' || isOwnEncryption(scan)) return granted(actorIsDepositor);
      return granted(scan.released && actorIsDepositor);
    case 'infected':
      return granted(use === 'download' && scan.released && actorIsDepositor);
    default:
      // Statut inconnu (donnée corrompue, type contourné) : refus, jamais d'accès par défaut.
      return { ok: false, refusal: 'scan-pending' };
  }
}
