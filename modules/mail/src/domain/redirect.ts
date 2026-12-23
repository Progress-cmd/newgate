// Redirections (D-105) : destination acceptée, et limites du code qui prouve qu'elle est d'accord.
import { RedirectDestinationError } from './errors.ts';

export const CODE_TTL_MINUTES = 30;
export const CODE_ATTEMPTS = 5;

const DESTINATION =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * Une seule adresse, en minuscules. Ni une adresse de la personne (la redirection tournerait en
 * rond), ni le domaine technique (il ne sert qu'aux avis de non-remise).
 */
export function redirectDestination(
  raw: string,
  own: readonly string[],
  accountDomain: string,
): string {
  const address = raw.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (
    address.length > 254 ||
    at > 64 ||
    !DESTINATION.test(address) ||
    own.includes(address) ||
    address.slice(at + 1) === accountDomain
  ) {
    throw new RedirectDestinationError();
  }
  return address;
}
