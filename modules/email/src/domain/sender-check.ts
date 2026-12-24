// Authentification de l'expéditeur (SPF, DKIM, DMARC), telle que Stalwart l'a vérifiée à la réception.
// Il ajoute son en-tête Authentication-Results au-dessus des autres sans retirer ceux qu'un
// expéditeur aurait écrits : seul le premier fait foi.

import { IMPORT_AUTHSERV } from './import-mark.ts';

const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** L'en-tête de Stalwart tient en quelques centaines d'octets. */
const MAX_HEADER = 8 * 1024;

/**
 * Un domaine répond de lui-même et de ses sous-domaines. Pas l'inverse, contrairement à DMARC : un
 * hébergeur donne des sous-domaines à n'importe qui, et rien ne le dit ici.
 */
const vouches = (signer: string, sender: string) =>
  sender === signer || sender.endsWith(`.${signer}`);

/**
 * Domaine qui a signé. Seule la première propriété compte, et jamais une valeur entre guillemets :
 * elle porte une partie locale choisie par l'expéditeur, espaces et fausses propriétés comprises.
 */
const signerOf = (result: string) =>
  /^dkim=pass header\.(?:d=|i=[^\s"]*@)([^\s@"]+)(?: |$)/.exec(result)?.[1];

/** Domaine du MAIL FROM, dernière propriété du résultat. */
function envelopeOf(result: string): string | undefined {
  const property = ' smtp.mailfrom=';
  const at = result.lastIndexOf(property);
  if (!result.startsWith('spf=pass ') || at === -1) return undefined;
  const address = result.slice(at + property.length);
  const domain = domainOf(address);
  return address.includes('@') && /^[^\s"]+$/.test(domain) ? domain : undefined;
}

/**
 * `true` : le domaine de l'adresse affichée est authentifié ; `false` : il ne l'est pas ; `null` :
 * message sans passage par le MX (compte de la même instance, import), donc non vérifié.
 */
export function senderVerified(
  headers: readonly string[] | null | undefined,
  from: readonly { name: string | null; email: string }[],
): boolean | null {
  const own = headers?.[0];
  if (own === undefined) return null;
  // Message importé (D-106) : notre marque, au-dessus de ce que d'autres serveurs ont écrit.
  if (own.trimStart().startsWith(`${IMPORT_AUTHSERV};`)) return null;
  // Lu dans le fil principal : un en-tête démesuré vient d'un expéditeur, pas de Stalwart.
  if (own.length > MAX_HEADER) return false;
  const sender = from.length === 1 ? domainOf(from[0]?.email ?? '') : '';
  if (sender === '') return false;
  // Un résultat par ligne repliée : une adresse ne peut pas contenir de saut de ligne, donc pas
  // inventer un résultat.
  const results = own.split(/;[ \t]*\r?\n[ \t]+/).map((line) => line.trim());
  const dmarc = /^dmarc=([a-z]+)/.exec(results.at(-1) ?? '')?.[1];
  if (dmarc === 'pass') return true;
  if (dmarc !== 'none') return false;
  return results.some((result) => {
    const domain = signerOf(result) ?? envelopeOf(result);
    return domain !== undefined && vouches(domain.toLowerCase(), sender);
  });
}
