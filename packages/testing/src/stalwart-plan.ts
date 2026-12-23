import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Valeurs propres à une instance, injectées dans `infra/stalwart/plan.ndjson.tmpl` (D-66). */
export interface StalwartPlanValues {
  /** Émetteur des jetons dérivés : `core` (D-61). */
  issuerUrl: string;
  /** Domaine technique des comptes DAV (`<userId>@<domaine>`, arbitrage E6). */
  technicalDomain: string;
  /** Adresse de l'écoute HTTP de Stalwart (`hôte:port`). */
  httpBind: string;
  /** Mail (D-72 à D-78) : écoutes SMTP et IMAP, domaines des adresses lisibles. */
  mail?: StalwartMailValues;
}

export interface StalwartMailValues {
  /** Adresses (`hôte:port`) : MX (25), soumission TLS (465), soumission STARTTLS (587), IMAP (993). */
  binds: { smtp: string; submissions: string; submission: string; imaps: string };
  /** Adresses dont les écoutes mail croient l'en-tête PROXY v2 (Traefik, D-82) ; aucune par défaut. */
  proxyTrustedNetworks?: readonly string[];
  /** Domaines des adresses lisibles (D-74), signés par DKIM automatique. */
  domains?: readonly string[];
}

/**
 * Rotation des clés DKIM : dix ans, donc jamais d'office (90 jours par défaut dans Stalwart). Le DNS
 * est tenu à la main (dns-records.txt) : une clé tournée seule signerait sans être publiée.
 */
export const DKIM_ROTATE_AFTER_MS = 10 * 365 * 24 * 60 * 60 * 1000;

/**
 * Taille maximale d'un message reçu, et le plus haut droit d'usage `mailMaxMessageMb`. Un compte sans
 * plafond déclaré par `admin mail-addresses` a le plus bas droit du catalogue (D-78).
 */
export const MAIL_MAX_MESSAGE_BYTES = 50 * 1024 * 1024;

/** Règles antispam épinglées dans l'image newgate-stalwart (D-78, tâche 3 du plan 2.2). */
export const SPAM_RULES_FILE_URL = 'file:///usr/share/stalwart/spam-filter-rules.json';

/**
 * Compte de service des adresses (D-105), créé par le plan : il lit et modifie les comptes, rien de plus
 * que le rôle `user` pour le reste. Identifiant fixe, hors des UUIDv7 des utilisateurs.
 */
export const ADDRESS_SERVICE_ID = '00000000-0000-4000-8000-000000000105';

const TEMPLATE_URL = new URL('../../../infra/stalwart/plan.ndjson.tmpl', import.meta.url);

/**
 * Rend le plan NDJSON appliqué par `stalwart-cli apply`. Un espace réservé est toujours une chaîne
 * JSON entière (`"{{nom}}"`) et il est remplacé par l'encodage JSON de la valeur : une valeur ne
 * peut donc pas sortir de sa chaîne ni ajouter de propriété.
 */
export function renderStalwartPlan(
  values: StalwartPlanValues,
  template: string = readFileSync(TEMPLATE_URL, 'utf8'),
): string {
  const known = values as unknown as Record<string, unknown>;
  const rendered = template.replace(/"\{\{(\w+)\}\}"/g, (_match, name: string) => {
    if (!Object.hasOwn(known, name)) throw new Error(`no value for placeholder ${name}`);
    return JSON.stringify(known[name]);
  });
  if (rendered.includes('{{')) {
    throw new Error('a placeholder must be a whole JSON string, such as "{{name}}"');
  }
  const lines = rendered.split('\n').map((line, index) => {
    if (line.trim() === '') return line;
    try {
      return JSON.parse(line) as unknown;
    } catch {
      throw new Error(`plan line ${String(index + 1)} is not JSON`);
    }
  });
  return values.mail ? withMail(lines, values.mail) : rendered;
}

interface PlanOperation {
  '@type': string;
  object: string;
  matchOn?: string[];
  value: Record<string, Record<string, unknown>>;
}

/**
 * Ajoute le mail au plan rendu : écoutes dans la même réconciliation que HTTP (une écoute absente
 * du plan est supprimée), puis un domaine à DKIM automatique par domaine d'adresses lisibles.
 */
function withMail(lines: unknown[], mail: StalwartMailValues): string {
  const listener = (name: string, protocol: string, bind: string, implicitTls: boolean) => ({
    [name]: {
      name,
      protocol,
      bind: { [bind]: true },
      useTls: true,
      implicitTls,
      ...(mail.proxyTrustedNetworks
        ? {
            overrideProxyTrustedNetworks: Object.fromEntries(
              mail.proxyTrustedNetworks.map((network) => [network, true]),
            ),
          }
        : {}),
    },
  });
  const isListeners = (line: unknown): line is PlanOperation =>
    typeof line === 'object' &&
    line !== null &&
    (line as PlanOperation).object === 'NetworkListener' &&
    (line as PlanOperation)['@type'] === 'reconcile';
  const reconcile = lines.find(isListeners);
  if (!reconcile) throw new Error('no NetworkListener reconcile in the template');
  Object.assign(
    reconcile.value,
    listener('smtp', 'smtp', mail.binds.smtp, false),
    listener('submissions', 'smtp', mail.binds.submissions, true),
    listener('submission', 'smtp', mail.binds.submission, false),
    listener('imaps', 'imap', mail.binds.imaps, true),
  );
  const domains = (mail.domains ?? []).map((name, index) => ({
    '@type': 'upsert',
    object: 'Domain',
    matchOn: ['name'],
    value: {
      [`dom-mail-${String(index)}`]: {
        name,
        certificateManagement: { '@type': 'Manual' },
        dkimManagement: { '@type': 'Automatic', rotateAfter: DKIM_ROTATE_AFTER_MS },
        dnsManagement: { '@type': 'Manual' },
      },
    },
  }));
  return [...lines, ...domains]
    .filter((line) => line !== '')
    .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
    .concat('')
    .join('\n');
}

/**
 * Mot de passe de l'administrateur du mode récupération : hexadécimal, comme deploy.sh. Avec un
 * « - » en tête, stalwart-cli le lirait comme une option ; avec un « _ », Stalwart le prendrait
 * pour un hachage (BSDi crypt) et refuserait la connexion (401).
 */
export function recoveryAdminPassword(): string {
  return randomBytes(24).toString('hex');
}
