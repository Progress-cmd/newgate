// Erreurs du webmail, traduites en problèmes RFC 9457 par les routes. Aucune ne porte le contenu
// d'un message dans son texte (journaux).

export class InvalidCursorError extends Error {
  constructor() {
    super('Curseur invalide');
    this.name = 'InvalidCursorError';
  }
}

/** Seuls la Corbeille et les Indésirables se vident. */
export class MailboxNotEmptiableError extends Error {
  constructor() {
    super('Ce dossier ne se vide pas');
    this.name = 'MailboxNotEmptiableError';
  }
}

/** Expéditeur qui n'est pas une adresse de l'utilisateur. */
export class ForbiddenSenderError extends Error {
  constructor() {
    super('Adresse d’expédition refusée');
    this.name = 'ForbiddenSenderError';
  }
}

/** Pièce jointe ou message au-delà du droit d'usage `mailMaxMessageMb`. */
export class MessageTooLargeError extends Error {
  constructor() {
    super('Message trop volumineux');
    this.name = 'MessageTooLargeError';
  }
}

export class NoRecipientError extends Error {
  constructor() {
    super('Aucun destinataire');
    this.name = 'NoRecipientError';
  }
}

/** Plafond d'envoi du jour atteint (`mailSendPerDay`, D-78) : rien n'est parti. */
export class SendLimitReachedError extends Error {
  constructor() {
    super('Plafond d’envoi atteint');
    this.name = 'SendLimitReachedError';
  }
}

/** Aucun destinataire accepté : rien n'est parti, le message est resté un brouillon. */
export class RecipientsRefusedError extends Error {
  constructor() {
    super('Destinataires refusés');
    this.name = 'RecipientsRefusedError';
  }
}

/** Le message existe mais n'est plus un brouillon : le plus souvent, il est déjà parti. */
export class NotDraftError extends Error {
  constructor() {
    super('Ce message n’est plus un brouillon');
    this.name = 'NotDraftError';
  }
}

/** Ce brouillon est déjà en cours d'envoi ou d'enregistrement. */
export class DraftBusyError extends Error {
  constructor() {
    super('Brouillon déjà en cours de traitement');
    this.name = 'DraftBusyError';
  }
}

/** Trop de messages demandés à la fois par cet utilisateur. */
export class BusyError extends Error {
  constructor() {
    super('Trop de messages demandés à la fois');
    this.name = 'BusyError';
  }
}

/** Dossier standard : ni renommé, ni supprimé. */
export class MailboxProtectedError extends Error {
  constructor() {
    super('Dossier standard');
    this.name = 'MailboxProtectedError';
  }
}

/** Un autre dossier porte déjà ce nom. */
export class MailboxNameTakenError extends Error {
  constructor() {
    super('Nom de dossier déjà pris');
    this.name = 'MailboxNameTakenError';
  }
}

/** Le dossier contient des messages ou des dossiers : le supprimer les détruirait. */
export class MailboxNotEmptyError extends Error {
  constructor() {
    super('Dossier non vide');
    this.name = 'MailboxNotEmptyError';
  }
}

/** Nombre maximal de dossiers atteint. */
export class MailboxLimitError extends Error {
  constructor() {
    super('Trop de dossiers');
    this.name = 'MailboxLimitError';
  }
}
