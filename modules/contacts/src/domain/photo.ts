// Photo d'un contact : JPEG ou PNG, reconnus à leurs premiers octets, jamais au type annoncé.

/**
 * Taille d'une photo envoyée. Stalwart refuse une fiche de plus de 512 Kio, et la photo y pèse un
 * tiers de plus (base64) : il reste de la place pour le reste de la fiche.
 */
export const PHOTO_MAX_BYTES = 256 * 1024;

/** Photo trop lourde, ou fiche qui le deviendrait. */
export class PhotoTooLargeError extends Error {
  constructor() {
    super('Photo trop lourde');
    this.name = 'PhotoTooLargeError';
  }
}

/** Ni JPEG ni PNG. */
export class UnreadablePhotoError extends Error {
  constructor() {
    super('Photo illisible');
    this.name = 'UnreadablePhotoError';
  }
}

export type PhotoType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

const starts = (bytes: Uint8Array, signature: readonly number[], at = 0) =>
  signature.every((byte, i) => bytes[at + i] === byte);

/** Type d'une image que tout navigateur affiche ; `undefined` pour le reste (SVG compris). */
export function photoType(bytes: Uint8Array): PhotoType | undefined {
  if (starts(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (starts(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (starts(bytes, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  return undefined;
}
