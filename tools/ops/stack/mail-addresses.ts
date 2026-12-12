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
        }
      : {},
  )}\n`;
}

/** Domaines de mail, le principal d'abord. */
export function mailDomains(instance: Instance): string[] {
  return instance.mail ? [instance.mail.domains.primary, ...instance.mail.domains.secondary] : [];
}
