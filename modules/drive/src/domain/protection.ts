// Mot de passe posé dans un PDF ou un document Office lui-même (D-115) : ce qui s'y prête, et comment le reconnaître.
// Pur : sans I/O.
import { extensionOf } from './office.ts';

export type ProtectableKind = 'pdf' | 'office';

/** Traité en mémoire : `core` n'en a que 512 Mio (mesures dans le plan de D-115). */
export const MAX_PROTECTABLE_BYTES = 25 * 2 ** 20;
/** Chiffré, un fichier grossit un peu : NewGate doit rouvrir ses propres copies. */
export const MAX_LOCKED_BYTES = MAX_PROTECTABLE_BYTES + 2 ** 20;
/** Un PDF ne retient que 127 octets d'un mot de passe : le reste serait ignoré sans le dire. */
export const MAX_DOCUMENT_PASSWORD_BYTES = 127;

const KINDS: ReadonlyMap<string, ProtectableKind> = new Map([
  ['pdf', 'pdf'],
  ['docx', 'office'],
  ['xlsx', 'office'],
  ['pptx', 'office'],
]);

export const PROTECTABLE_EXTENSIONS: readonly string[] = [...KINDS.keys()];

/** D'après son nom ; le contenu, lui, est vérifié par le fil qui le lit. */
export const protectableKind = (name: string): ProtectableKind | null =>
  KINDS.get(extensionOf(name)) ?? null;

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
/** Seul flux d'un conteneur OLE qui porte ce nom : un document Office chiffré. */
const ENCRYPTED_PACKAGE = Buffer.from('EncryptedPackage', 'utf16le');
const ENCRYPT = Buffer.from('/Encrypt');
const PDF_WINDOW = 1024;
/** De quoi retrouver un repère coupé entre deux morceaux, et ce qui le suit. */
const OVERLAP = 64;

/** `/Encrypt 12 0 R` ou `/Encrypt <<…` : jamais `/EncryptMetadata`. Le dictionnaire de fin d'un PDF est toujours en clair. */
function hasEncryptEntry(bytes: Buffer): boolean {
  for (let at = bytes.indexOf(ENCRYPT); at >= 0; at = bytes.indexOf(ENCRYPT, at + 1)) {
    const after = bytes.toString('latin1', at + ENCRYPT.length, at + ENCRYPT.length + 16);
    if (/^\s*(?:\d|<<)/.test(after)) return true;
  }
  return false;
}

/** Reconnaît au passage, morceau par morceau, un PDF ou un document Office protégé par mot de passe. */
export function createLockFinder(): {
  push: (chunk: Uint8Array) => void;
  locked: () => boolean;
} {
  let head: Buffer = Buffer.alloc(0);
  let tail: Buffer = Buffer.alloc(0);
  let pdf = false;
  let office = false;
  return {
    push(chunk) {
      if (head.length < PDF_WINDOW) {
        head = Buffer.concat([head, chunk.subarray(0, PDF_WINDOW - head.length)]);
      }
      const seen = Buffer.concat([tail, chunk]);
      pdf ||= hasEncryptEntry(seen);
      office ||= seen.includes(ENCRYPTED_PACKAGE);
      // Copie : une tranche garderait tout le morceau en mémoire.
      tail = Buffer.from(seen.subarray(Math.max(0, seen.length - OVERLAP)));
    },
    locked: () =>
      (office && head.subarray(0, OLE.length).equals(OLE)) || (pdf && head.includes('%PDF-')),
  };
}
