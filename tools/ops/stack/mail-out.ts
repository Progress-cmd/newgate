// Sortie réseau du mail (D-73, D-82) : réseau mail-out, seul de la stack à sortir, réservé à Stalwart
// et à Unbound. Adresses fixes, que firewall.sh filtre sur l'hôte.
import type { Instance } from '../instance.ts';

export const UNBOUND_IMAGE =
  'klutchell/unbound:1.26.3@sha256:708f2bb58bf9e3939f01b2a56007fbf07a306b966188a651b783d9816135d1cc';

/** Nom de l'interface du réseau sur l'hôte (15 caractères au plus). */
export const MAIL_OUT_BRIDGE = 'ng-mail-out';

/** Adresse n° `index` du sous-réseau (la première, .1, est la passerelle de Docker). */
function address(subnet: string, index: number): string {
  const bytes = (subnet.split('/')[0] ?? '').split('.').map(Number);
  bytes[3] = (bytes[3] ?? 0) + index;
  return bytes.join('.');
}

export const unboundIp = (instance: Instance): string => address(instance.mailOutSubnet, 2);
export const stalwartOutIp = (instance: Instance): string => address(instance.mailOutSubnet, 3);

export const renderUnboundConf = (template: string, subnet: string): string =>
  template.replaceAll('__NEWGATE_MAIL_OUT_SUBNET__', subnet);
