/** Erreur d'administration au message sûr : ni secret, ni nom de fichier ; affiché tel quel. */
export class AdminError extends Error {
  override readonly name = 'AdminError';
}
