import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';

const PRINTABLE_ASCII = /^[\x21-\x7e]{16,}$/;

export class WeakRolePasswordError extends Error {
  constructor() {
    super('Mot de passe de rôle refusé : au moins 16 caractères ASCII imprimables, sans espace');
    this.name = 'WeakRolePasswordError';
  }
}

/** ASCII imprimable uniquement : évite la normalisation SASLprep, que nous n'implémentons pas. */
export function assertRolePassword(password: string): void {
  if (!PRINTABLE_ASCII.test(password)) throw new WeakRolePasswordError();
}

/**
 * Vérificateur SCRAM-SHA-256 (RFC 5802 / 7677), au format stocké par Postgres dans pg_authid.
 * Calculé côté client : le mot de passe ne transite jamais dans une instruction SQL.
 */
export function scramVerifier(
  password: string,
  opts: { salt?: Buffer; iterations?: number } = {},
): string {
  const salt = opts.salt ?? randomBytes(16);
  const iterations = opts.iterations ?? 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, 'sha256');
  const clientKey = createHmac('sha256', salted).update('Client Key').digest();
  const storedKey = createHash('sha256').update(clientKey).digest();
  const serverKey = createHmac('sha256', salted).update('Server Key').digest();
  const b64 = (b: Buffer): string => b.toString('base64');
  return [
    'SCRAM-SHA-256',
    `${String(iterations)}:${b64(salt)}`,
    `${b64(storedKey)}:${b64(serverKey)}`,
  ].join('$');
}
