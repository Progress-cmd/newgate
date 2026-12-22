// Sortie de l'antivirus (D-88) : réseau scan-out, réservé à freshclam, à adresse fixe, que scan-host.sh filtre sur
// l'hôte comme mail-host.sh filtre mail-out.
import type { Instance } from '../instance.ts';
import { address } from './mail-out.ts';

/** Nom de l'interface du réseau sur l'hôte (15 caractères au plus). */
export const SCAN_OUT_BRIDGE = 'ng-scan-out';

/** Nom du volume des signatures : explicite, pour que l'hôte (scan-host.sh) l'atteigne sans passer par compose. */
export const CLAMAV_DB_VOLUME = 'newgate-clamav-db';

/** freshclam : la seule adresse qui sort ; la première, .1, est la passerelle de Docker. */
export const freshclamIp = (instance: Instance): string => address(instance.scanOutSubnet, 2);

/**
 * Pare-feu de scan-out : TCP 443 pour freshclam. Avec `scanResolver`, UDP et TCP 53 vers ce résolveur seul, avant
 * le refus des adresses privées (un résolveur du domicile en est une). Sans lui, aucune règle DNS : le résolveur
 * intégré de Docker interroge celui de l'hôte depuis l'hôte (fait 9).
 */
export function renderScanFirewall(instance: Instance, template: string): string {
  const resolver = instance.scanResolver;
  const dns =
    resolver === undefined
      ? ''
      : [
          "    # Le résolveur amont de l'hôte, et lui seul (scanResolver).",
          `    ip saddr ${freshclamIp(instance)} ip daddr ${resolver} udp dport 53 accept`,
          `    ip saddr ${freshclamIp(instance)} ip daddr ${resolver} tcp dport 53 accept`,
        ].join('\n');
  return template
    .replaceAll('__NEWGATE_SCAN_OUT_BRIDGE__', SCAN_OUT_BRIDGE)
    .replaceAll('__NEWGATE_FRESHCLAM_IP__', freshclamIp(instance))
    .replace('__NEWGATE_SCAN_DNS_RULES__', () => dns);
}
