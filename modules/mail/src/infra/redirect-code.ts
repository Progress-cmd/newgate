// Code de confirmation d'une redirection (D-105) : seule son empreinte va en base.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

export function newCode(): string {
  return String(randomInt(100_000_000)).padStart(8, '0');
}

/** L'empreinte est liée à la redirection : un code ne vaut que pour elle. */
export function hashCode(redirectId: string, code: string): string {
  return createHash('sha256').update(`${redirectId}:${code}`).digest('hex');
}

export function codeMatches(redirectId: string, code: string, hash: string): boolean {
  const [given, expected] = [hashCode(redirectId, code), hash].map((h) => Buffer.from(h, 'hex'));
  return (
    given !== undefined &&
    expected !== undefined &&
    given.length === expected.length &&
    timingSafeEqual(given, expected)
  );
}
