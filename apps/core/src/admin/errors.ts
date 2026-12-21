/** Erreur d'administration au message sûr : ni secret, ni nom de fichier ; affiché tel quel. */
export class AdminError extends Error {
  override readonly name = 'AdminError';
}

/** Erreur d'usage (options ou arguments) : code 1, avec l'usage. */
export class UsageError extends Error {}
