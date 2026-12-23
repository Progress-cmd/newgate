// Adresses créées par l'utilisateur (D-105) : forme admise et noms réservés.
import { z } from 'zod';
import { AddressUnavailableError } from './errors.ts';

/**
 * Noms que seul `instance.yaml` attribue. Recevoir le mail des cinq premiers suffit à obtenir un
 * certificat TLS du domaine (CA/Browser Forum) ; les autres engagent l'instance.
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set([
  'admin',
  'administrator',
  'webmaster',
  'hostmaster',
  'postmaster',
  'abuse',
  'root',
  'security',
  'noreply',
  'no-reply',
  'mailer-daemon',
]);

/** Minuscules, chiffres, `.`, `-` et `_` ; ni au début, ni à la fin, ni deux points de suite. */
const NAME = /^(?!.*\.\.)[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/;

/** Adresse normalisée ; ZodError si elle est mal formée, AddressUnavailableError si réservée. */
export function newAddress(raw: string, domains: readonly string[]): string {
  const address = z
    .string()
    .trim()
    .toLowerCase()
    .max(320)
    .refine((value) => {
      const at = value.indexOf('@');
      return at > 0 && NAME.test(value.slice(0, at)) && domains.includes(value.slice(at + 1));
    })
    .parse(raw);
  if (RESERVED_NAMES.has(address.slice(0, address.indexOf('@')))) {
    throw new AddressUnavailableError();
  }
  return address;
}
