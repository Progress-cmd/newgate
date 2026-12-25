// Ce que partagent les deux façons de chiffrer un document : `qpdf` et le fil des documents Office (D-115).
import type { ProtectableKind } from '../domain/protection.ts';

export type CipherFailure =
  | 'broken-document'
  /** Trop de mémoire ou de temps : pas la faute de la personne. */
  | 'too-complex'
  | 'wrong-password'
  /** Le modifier casserait sa signature. */
  | 'signed-document'
  | 'already-protected'
  | 'not-protected';

export class DocumentCipherError extends Error {
  readonly reason: CipherFailure;

  constructor(reason: CipherFailure) {
    super(`Document refusé (${reason})`);
    this.name = 'DocumentCipherError';
    this.reason = reason;
  }
}

/** De core vers le fil. */
export interface CipherOrder {
  action: 'protect' | 'unprotect';
  kind: ProtectableKind;
  bytes: Uint8Array<ArrayBuffer>;
  password: string;
}
/** Le même mot de passe s'écrit de deux façons selon le clavier (`é` composé ou non). */
export const spellings = (password: string) => [...new Set([password, password.normalize('NFC')])];
