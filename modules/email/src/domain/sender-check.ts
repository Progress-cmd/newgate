// Authentification de l'expéditeur (SPF, DKIM, DMARC), telle que Stalwart l'a vérifiée à la réception.
// Il ajoute son en-tête Authentication-Results au-dessus des autres sans retirer ceux qu'un
// expéditeur aurait écrits : seul le premier fait foi.
import type { Address } from './views.ts';

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** Même domaine, ou sous-domaine l'un de l'autre (alignement souple de DMARC). */
const aligned = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

/**
 * `true` : le domaine de l'adresse affichée est authentifié ; `false` : il ne l'est pas ; `null` :
 * message sans passage par le MX (compte de la même instance, import), donc non vérifié.
 */
export function senderVerified(
  headers: readonly string[] | null | undefined,
  from: readonly Address[],
): boolean | null {
  const own = headers?.[0];
  if (own === undefined) return null;
  const sender = from.length === 1 ? domainOf(from[0]?.email ?? '') : '';
  if (sender === '') return false;
  // Un résultat par ligne repliée : une adresse ne peut pas contenir de saut de ligne, donc pas
  // inventer un résultat.
  const results = own.split(/;[ \t]*\r?\n[ \t]+/).map((line) => line.trim());
  const dmarc = /^dmarc=([a-z]+)/.exec(results.at(-1) ?? '')?.[1];
  if (dmarc === 'pass') return true;
  if (dmarc !== 'none') return false;
  return results.some((result) => {
    const domain =
      /^dkim=pass\b.*?\sheader\.(?:d=|i=\S*@)([^\s@]+)/.exec(result)?.[1] ??
      /^spf=pass\b.*\ssmtp\.mailfrom=.*@([^\s@"]+)$/.exec(result)?.[1];
    return domain !== undefined && aligned(domain.toLowerCase(), sender);
  });
}
