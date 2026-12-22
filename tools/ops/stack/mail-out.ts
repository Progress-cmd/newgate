// Sortie réseau du mail (D-73, D-82) : réseau mail-out, seul de la stack à sortir, réservé à Stalwart
// et à Unbound. Adresses fixes, que mail-host.sh filtre sur l'hôte.
import type { Instance } from '../instance.ts';

export const UNBOUND_IMAGE =
  'klutchell/unbound:1.26.3@sha256:708f2bb58bf9e3939f01b2a56007fbf07a306b966188a651b783d9816135d1cc';

/** Nom de l'interface du réseau sur l'hôte (15 caractères au plus). */
export const MAIL_OUT_BRIDGE = 'ng-mail-out';

/** Adresse n° `index` du sous-réseau (la première, .1, est la passerelle de Docker). */
export function address(subnet: string, index: number): string {
  const bytes = (subnet.split('/')[0] ?? '').split('.').map(Number);
  bytes[3] = (bytes[3] ?? 0) + index;
  return bytes.join('.');
}

export const unboundIp = (instance: Instance): string => address(instance.mailOutSubnet, 2);
export const stalwartOutIp = (instance: Instance): string => address(instance.mailOutSubnet, 3);

export const renderUnboundConf = (template: string, subnet: string): string =>
  template.replaceAll('__NEWGATE_MAIL_OUT_SUBNET__', subnet);

/** Pare-feu de mail-out : 25 et 443 pour Stalwart (le port du relais au lieu de 25), 53 pour Unbound. */
export function renderMailFirewall(instance: Instance, template: string): string {
  const outbound = instance.mail?.outbound;
  const delivery = outbound?.mode === 'relay' ? outbound.port : 25;
  return template
    .replaceAll('__NEWGATE_MAIL_OUT_BRIDGE__', MAIL_OUT_BRIDGE)
    .replaceAll('__NEWGATE_UNBOUND_IP__', unboundIp(instance))
    .replaceAll('__NEWGATE_STALWART_IP__', stalwartOutIp(instance))
    .replaceAll('__NEWGATE_MAIL_OUT_PORTS__', [...new Set([delivery, 443])].join(', '));
}
