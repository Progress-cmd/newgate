// Erreurs du module mail. Les routes des modules calendar et contacts les traduisent en
// problèmes RFC 9457 ; aucune ne porte de donnée de Stalwart ni de valeur reçue.

/** Un appel JMAP sort de ce que la portée permet (méthode, capacité, autre compte) : refusé avant l'envoi. */
export class ForbiddenCallError extends Error {
  constructor(reason: string) {
    super(`Appel JMAP refusé : ${reason}`);
    this.name = 'ForbiddenCallError';
  }
}

/** Stalwart ne répond pas, répond en erreur ou hors délai (D-60 : 5 s par requête). */
export class StalwartUnavailableError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(`Stalwart indisponible : ${reason}`, options);
    this.name = 'StalwartUnavailableError';
  }
}

/** Réponse de Stalwart au-delà de la taille admise (5 Mio). */
export class StalwartResponseTooLargeError extends Error {
  constructor() {
    super('Réponse de Stalwart trop volumineuse');
    this.name = 'StalwartResponseTooLargeError';
  }
}

/** Contenu envoyé au-delà de la limite de l'appelant. */
export class BlobTooLargeError extends Error {
  constructor() {
    super('Contenu trop volumineux');
    this.name = 'BlobTooLargeError';
  }
}

/** Compte Stalwart de l'utilisateur suspendu côté NewGate (`mail.accounts.status`). */
export class AccountDisabledError extends Error {
  constructor() {
    super('Compte d’agenda et de contacts désactivé');
    this.name = 'AccountDisabledError';
  }
}

/** Le nom de compte de cet utilisateur est déjà rattaché à un autre tenant : jamais partagé. */
export class AccountConflictError extends Error {
  constructor() {
    super('Compte d’agenda et de contacts rattaché à un autre tenant');
    this.name = 'AccountConflictError';
  }
}

/** Ressource absente ou appartenant à un autre compte : même réponse dans les deux cas. */
export class NotFoundError extends Error {
  constructor() {
    super('Ressource introuvable');
    this.name = 'NotFoundError';
  }
}

/**
 * La boîte (messages, agendas et contacts) a atteint sa limite, ou son nombre maximal d'objets : rien de
 * nouveau n'y entre (D-120).
 */
export class MailboxFullError extends Error {
  constructor() {
    super('Boîte pleine');
    this.name = 'MailboxFullError';
  }
}

/** Écriture refusée par Stalwart : `overQuota` se dit à l'utilisateur, le reste est une panne. */
export const refusedWrite = (
  type: unknown,
  reason: string,
): MailboxFullError | StalwartUnavailableError =>
  type === 'overQuota' ? new MailboxFullError() : new StalwartUnavailableError(reason);

/** Nombre maximal de mots de passe d'application atteint (`maxAppPasswords`, D-62). */
export class AppPasswordLimitError extends Error {
  constructor() {
    super('Nombre maximal de mots de passe d’application atteint');
    this.name = 'AppPasswordLimitError';
  }
}

/** L'utilisateur n'a pas d'adresse lisible, ou l'instance pas de mail : rien à ouvrir en IMAP. */
export class MailNotAvailableError extends Error {
  constructor() {
    super('Aucune adresse mail pour ce compte');
    this.name = 'MailNotAvailableError';
  }
}

/** Un autre agenda du compte a déjà ce nom et cette couleur : rien ne les distinguerait (D-103). */
export class DuplicateCalendarError extends Error {
  constructor() {
    super('Un autre agenda a déjà ce nom et cette couleur');
    this.name = 'DuplicateCalendarError';
  }
}

/** Les membres de ce tenant ne peuvent pas créer d'adresses (`mail.openTo`, D-105). */
export class AddressesClosedError extends Error {
  constructor() {
    super('Création d’adresses fermée');
    this.name = 'AddressesClosedError';
  }
}

/** Adresse prise, réservée ou gardée pour son ancien titulaire : même réponse, sans dire laquelle. */
export class AddressUnavailableError extends Error {
  constructor() {
    super('Adresse indisponible');
    this.name = 'AddressUnavailableError';
  }
}

/** Nombre maximal d'adresses atteint (droit d'usage `mailMaxAddresses`). */
export class AddressLimitError extends Error {
  constructor() {
    super('Nombre maximal d’adresses atteint');
    this.name = 'AddressLimitError';
  }
}

/** Retirer la dernière adresse laisserait l'utilisateur sans mail. */
export class LastAddressError extends Error {
  constructor() {
    super('Dernière adresse du compte');
    this.name = 'LastAddressError';
  }
}

/** Destination refusée : mal formée, adresse de la personne elle-même, ou domaine technique. */
export class RedirectDestinationError extends Error {
  override name = 'RedirectDestinationError';
  constructor() {
    super('destination refusée');
  }
}

/** Code faux, expiré ou épuisé : la même réponse dans tous les cas. */
export class RedirectCodeError extends Error {
  override name = 'RedirectCodeError';
  constructor() {
    super('code refusé');
  }
}

/** Le dernier jour de l'absence est déjà passé : elle ne répondrait à personne. */
export class AbsenceOverError extends Error {
  override name = 'AbsenceOverError';
  constructor() {
    super('absence déjà terminée');
  }
}

/** L'adresse a une redirection active : l'arrêter d'abord. */
export class AddressRedirectedError extends Error {
  override name = 'AddressRedirectedError';
  constructor() {
    super('adresse redirigée');
  }
}
