// mail-addresses.json (D-74) : domaines et adresses de l'instance, lus par `admin mail-addresses` et
// `admin mail-dns` sur leur entrée standard. Une seule ligne : deploy.sh y ajoute les zones DNS.
import type { Instance } from '../instance.ts';

export function renderMailAddresses(instance: Instance): string {
  const mail = instance.mail;
  return `${JSON.stringify(
    mail
      ? {
          technicalDomain: instance.hosts.dav,
          mailHost: instance.hosts.mail,
          domains: mailDomains(instance),
          addresses: mail.addresses,
          // Codes des redirections, écrits de noreply@ (D-105) ; rien de plus si personne n'y a droit.
          ...(mail.openTo.length > 0 && { serviceMail: true }),
        }
      : {},
  )}\n`;
}

/** Domaines de mail, le principal d'abord. */
export function mailDomains(instance: Instance): string[] {
  return instance.mail ? [instance.mail.domains.primary, ...instance.mail.domains.secondary] : [];
}

/** Hôtes où les clients de mail cherchent leurs réglages, un par domaine (D-74). */
export function autoconfigHosts(instance: Instance): string[] {
  return mailDomains(instance).map((domain) => `autoconfig.${domain}`);
}
