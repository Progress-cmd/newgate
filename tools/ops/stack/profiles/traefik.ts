// Profil d'exposition `traefik` : derrière un Traefik existant, sur le réseau externe de l'instance.
// Tous les routeurs sont sur l'entrée de l'instance, en TLS 1.3 avec HSTS. Sur l'hôte auth, seul le
// realm newgate et ses ressources sont routés : /admin et /realms/master donnent 404 (Traefik). Sur
// l'hôte dav, seule la liste blanche DAV atteint Stalwart (D-63, D-70) ; sur les hôtes autoconfig,
// seule la configuration des clients de mail (D-74) ; sur l'hôte de contenu, seuls /v/, /d et, avec le
// mail, /m/ et /a/ (D-77, D-94).
import { AUTOCONFIG_PATHS, DAV_PATHS } from '../../../devstack/stalwart.ts';
import type { Instance, MailEntrypoint } from '../../instance.ts';
import { autoconfigHosts } from '../mail-addresses.ts';

export type RoutedService = 'core' | 'web' | 'keycloak' | 'stalwart';

/** Corps des imports .ics et .vcf et des écritures DAV : 10 Mio, comme core et Caddy en dev. */
export const BODY_LIMIT_BYTES = 10 * 1024 * 1024;

/** Middleware qui refuse (413) un corps plus grand que la limite. */
function bodyLimit(name: string): Record<string, string> {
  return {
    [`traefik.http.middlewares.${name}.buffering.maxRequestBodyBytes`]: String(BODY_LIMIT_BYTES),
  };
}

function router(
  instance: Instance,
  name: string,
  rule: string,
  port: number,
  middlewares: readonly string[] = [],
): Record<string, string> {
  const r = `traefik.http.routers.${name}`;
  return {
    'traefik.enable': 'true',
    'traefik.docker.network': instance.traefik.network,
    [`${r}.rule`]: rule,
    [`${r}.entrypoints`]: instance.traefik.entrypoint,
    [`${r}.tls`]: 'true',
    [`${r}.tls.options`]: instance.traefik.tlsOptions,
    // Chaque conteneur définit son middleware : un conteneur recréé n'en prive pas les autres.
    [`${r}.middlewares`]: [`${name}-hsts@docker`, ...middlewares.map((m) => `${m}@docker`)].join(
      ',',
    ),
    [`traefik.http.middlewares.${name}-hsts.headers.stsSeconds`]: String(
      instance.traefik.hstsSeconds,
    ),
    [`traefik.http.middlewares.${name}-hsts.headers.stsIncludeSubdomains`]: 'false',
    [`traefik.http.middlewares.${name}-hsts.headers.stsPreload`]: 'false',
    [`${r}.service`]: name,
    [`traefik.http.services.${name}.loadbalancer.server.port`]: String(port),
  };
}

/** Ports de Stalwart par entrée TCP ; `passthrough` : TLS implicite, terminé par Stalwart. */
const MAIL_PORTS: Record<MailEntrypoint, { port: number; passthrough: boolean }> = {
  smtp: { port: 25, passthrough: false },
  submissions: { port: 465, passthrough: true },
  submission: { port: 587, passthrough: false },
  imaps: { port: 993, passthrough: true },
};

/**
 * Routeurs TCP du mail (D-82) : une entrée Traefik par port, et l'adresse réelle du client transmise
 * par PROXY v2 (antispam, bannissements). Sur 25 et 587 le serveur parle le premier : `HostSNI(*)`
 * sans TLS, seul routeur de son entrée.
 */
function mailRouters(instance: Instance): Record<string, string> {
  if (instance.mail === undefined) return {};
  return Object.fromEntries(
    (Object.keys(MAIL_PORTS) as MailEntrypoint[]).flatMap((entry) => {
      const name = `newgate-${entry}`;
      const { port, passthrough } = MAIL_PORTS[entry];
      return Object.entries({
        [`traefik.tcp.routers.${name}.rule`]: 'HostSNI(`*`)',
        [`traefik.tcp.routers.${name}.entrypoints`]: instance.traefik.mailEntrypoints[entry],
        [`traefik.tcp.routers.${name}.service`]: name,
        ...(passthrough ? { [`traefik.tcp.routers.${name}.tls.passthrough`]: 'true' } : {}),
        [`traefik.tcp.services.${name}.loadbalancer.server.port`]: String(port),
        [`traefik.tcp.services.${name}.loadbalancer.proxyprotocol.version`]: '2',
      });
    }),
  );
}

/**
 * Réglages que Thunderbird lit seul (D-74), sur `autoconfig.<domaine>` pour chaque domaine de mail. En
 * réseau privé comme IMAP et l'envoi (D-82). L'adresse de l'utilisateur est dans l'URL : pas de
 * journal d'accès.
 */
function autoconfigRouter(instance: Instance): Record<string, string> {
  if (instance.mail === undefined) return {};
  const hosts = autoconfigHosts(instance).map((h) => `Host(\`${h}\`)`);
  const paths = AUTOCONFIG_PATHS.map((p) => `Path(\`${p}\`)`);
  return {
    ...router(
      instance,
      'newgate-autoconfig',
      `(${hosts.join(' || ')}) && (${paths.join(' || ')})`,
      8080,
    ),
    ...unobserved('newgate-autoconfig'),
  };
}

/**
 * Limites de l'éditeur, par adresse. Mesuré sur la pile de dev : une ouverture à froid fait 83 à 96
 * demandes en moins de 2 s. La rafale laisse donc ouvrir trois documents d'affilée.
 */
const OFFICE_RATE = { average: 20, burst: 300 };
/**
 * Une WebSocket par document ouvert. Collabora n'en admet que 20 en tout (`home_mode`) : une adresse
 * n'en prend que la moitié, et peut les rouvrir toutes d'un coup après une coupure.
 */
const OFFICE_SOCKET_RATE = { average: 1, burst: 10 };
const OFFICE_SOCKETS = 10;
/** Envois simultanés, de 20 Mio au plus : Collabora les garde en mémoire avant de vérifier le jeton. */
const OFFICE_UPLOADS = 4;

/**
 * `GET /d` et les messages, par adresse. Un ticket d'aperçu permet 512 lectures, chacune précédée au pire
 * d'une requête préalable (origine opaque, en-tête Authorization) ; core admet 1200 demandes par minute et
 * par adresse, et répond 429 avec les en-têtes CORS que le proxy n'a pas. Le proxy ne refuse donc pas
 * avant lui. Les transferts simultanés (16 aperçus, D-95) sont bornés par core seul.
 *
 * Traefik oublie le seau d'une adresse après environ 2 s sans demande (3.8.1, à 20 par seconde) : un débit
 * par salves obtient la rafale entière toutes les 2 à 3 s. La limite ne borne qu'un flux continu ; ici
 * c'est la limite par minute de core qui tient.
 */
const CONTENT_RATE = { average: 20, burst: 1200 };
/** Fichiers statiques des pages : au pire la page, ses scripts et les 192 cMaps, polices et profils. */
const VIEWER_RATE = { average: 20, burst: 300 };
/**
 * Demandes simultanées vers /v/ par adresse : web n'a pas de limite propre. Un chargement normal reste sous
 * la moitié (la page et ses scripts, le worker, au plus les 14 polices, quelques cMaps et profils) ; en
 * HTTP/2 un navigateur les demande en même temps.
 */
const VIEWER_REQUESTS = 64;
/**
 * Agenda et contacts depuis un appareil, par adresse (D-119) : 600 demandes par minute en continu, et autant
 * d'avance. Un premier envoi de plus de 600 fiches, une par une, peut donc être freiné (429) ; la lecture,
 * groupée, ne l'est pas. Le seau est oublié après 2 s sans demande (voir CONTENT_RATE) : DAV_REQUESTS borne
 * les salves, qui n'ont pas d'autre limite derrière elles.
 */
const DAV_RATE = { average: 10, burst: 600 };
/** Demandes simultanées vers Stalwart par adresse : plusieurs appareils derrière une même box. */
const DAV_REQUESTS = 32;
/** En IPv6, un abonné a tout un /64 : il compte pour une seule adresse. */
const IPV6_SUBNET = 64;

/**
 * Hôte de contenu vers core (D-77, D-94) : `GET /d` des aperçus, et les messages et pièces jointes avec le
 * mail. Ces chemins seulement : l'API n'est pas sur cet hôte. Le reste donne 404 (Traefik).
 */
function contentRouter(instance: Instance): Record<string, string> {
  if (instance.hosts.content === undefined) return {};
  const paths = [
    'Path(`/d`)',
    ...(instance.mail === undefined ? [] : ['PathPrefix(`/m/`)', 'PathPrefix(`/a/`)']),
  ];
  const any = paths.join(' || ');
  const rule = `Host(\`${instance.hosts.content}\`) && ${paths.length === 1 ? any : `(${any})`}`;
  return {
    ...router(instance, 'newgate-content', rule, 3000, ['newgate-content-rate']),
    ...rateLimit('newgate-content-rate', CONTENT_RATE, IPV6_SUBNET),
    ...unobserved('newgate-content'),
  };
}

/** Pages de visionneuse (D-95) : /v/ du même hôte, servies par web sur son port 8082. */
function viewerRouter(instance: Instance): Record<string, string> {
  if (instance.hosts.content === undefined) return {};
  const rule = `Host(\`${instance.hosts.content}\`) && PathPrefix(\`/v/\`)`;
  return {
    ...router(instance, 'newgate-viewer', rule, 8082, [
      'newgate-viewer-rate',
      'newgate-viewer-inflight',
    ]),
    ...rateLimit('newgate-viewer-rate', VIEWER_RATE, IPV6_SUBNET),
    ...inFlight('newgate-viewer-inflight', VIEWER_REQUESTS, IPV6_SUBNET),
    ...unobserved('newgate-viewer'),
  };
}

/**
 * Routeur dont l'adresse porte un secret (jeton d'édition, ticket, adresse mail) : ni journal d'accès,
 * ni trace, qui en garderait l'adresse elle aussi.
 */
function unobserved(name: string) {
  return {
    [`traefik.http.routers.${name}.observability.accessLogs`]: 'false',
    [`traefik.http.routers.${name}.observability.tracing`]: 'false',
  };
}

/** Adresses IPv6 regroupées par sous-réseau (Traefik 3.2 au moins). */
function subnetCriterion(limit: string, ipv6Subnet: number | undefined): Record<string, string> {
  return ipv6Subnet === undefined
    ? {}
    : { [`${limit}.sourcecriterion.ipstrategy.ipv6subnet`]: String(ipv6Subnet) };
}

/** Middleware qui limite (429) le débit de chaque adresse, en demandes par seconde. */
function rateLimit(name: string, limit: { average: number; burst: number }, ipv6Subnet?: number) {
  return {
    ...subnetCriterion(`traefik.http.middlewares.${name}.ratelimit`, ipv6Subnet),
    [`traefik.http.middlewares.${name}.ratelimit.average`]: String(limit.average),
    [`traefik.http.middlewares.${name}.ratelimit.burst`]: String(limit.burst),
  };
}

/**
 * Middleware qui limite (429) les demandes simultanées de chaque adresse. Profondeur 0 : l'adresse du
 * client. Par défaut, Traefik compterait par hôte demandé, donc pour tout le monde ensemble.
 */
function inFlight(name: string, amount: number, ipv6Subnet?: number) {
  const limit = `traefik.http.middlewares.${name}.inflightreq`;
  return {
    ...subnetCriterion(limit, ipv6Subnet),
    [`${limit}.amount`]: String(amount),
    [`${limit}.sourcecriterion.ipstrategy.depth`]: '0',
  };
}

/**
 * Éditeur Office (D-85) : vers web, qui porte la liste blanche, jamais vers Collabora. Le jeton
 * d'édition est dans l'adresse de la WebSocket : aucun journal d'accès sur ses routeurs.
 */
function officeRouters(instance: Instance): Record<string, string> {
  if (instance.hosts.office === undefined) return {};
  const host = `Host(\`${instance.hosts.office}\`)`;
  const socket = `${host} && Path(\`/cool/ws\`)`;
  const uploads = `${host} && Method(\`POST\`) && PathPrefix(\`/cool/\`)`;
  return {
    ...router(instance, 'newgate-office', host, 8081, ['newgate-office-rate']),
    ...rateLimit('newgate-office-rate', OFFICE_RATE),
    ...unobserved('newgate-office'),
    ...router(instance, 'newgate-office-ws', socket, 8081, [
      'newgate-office-ws-rate',
      'newgate-office-ws-inflight',
    ]),
    'traefik.http.routers.newgate-office-ws.priority': String(socket.length + 100),
    ...unobserved('newgate-office-ws'),
    ...rateLimit('newgate-office-ws-rate', OFFICE_SOCKET_RATE),
    ...inFlight('newgate-office-ws-inflight', OFFICE_SOCKETS),
    ...router(instance, 'newgate-office-uploads', uploads, 8081, [
      'newgate-office-rate',
      'newgate-office-uploads-inflight',
    ]),
    'traefik.http.routers.newgate-office-uploads.priority': String(uploads.length + 100),
    ...unobserved('newgate-office-uploads'),
    ...inFlight('newgate-office-uploads-inflight', OFFICE_UPLOADS),
  };
}

export function traefikLabels(instance: Instance): Record<RoutedService, Record<string, string>> {
  const app = `Host(\`${instance.hosts.app}\`)`;
  const auth = `Host(\`${instance.hosts.auth}\`)`;
  const dav = `Host(\`${instance.hosts.dav}\`)`;
  const davPaths = DAV_PATHS.map((p) =>
    p.endsWith('/') ? `PathPrefix(\`${p}\`)` : `Path(\`${p}\`)`,
  ).join(' || ');
  const imports = `${app} && (Path(\`/api/v1/calendar/imports\`) || Path(\`/api/v1/contacts/imports\`))`;
  return {
    core: {
      // Imports .ics et .vcf : corps borné au proxy, en plus de core. Priorité au-dessus de /api/.
      ...router(instance, 'newgate-imports', imports, 3000, ['newgate-imports-limit']),
      ...bodyLimit('newgate-imports-limit'),
      'traefik.http.routers.newgate-imports.priority': String(imports.length + 100),
      // /health/ready : la sonde de la supervision (Uptime Kuma) atteint core, pas web.
      ...router(
        instance,
        'newgate-api',
        `${app} && (PathPrefix(\`/api/\`) || Path(\`/health/ready\`))`,
        3000,
      ),
      // L'URL d'un téléchargement porte un ticket (D-46) : pas de journal d'accès de Traefik.
      ...unobserved('newgate-api'),
      ...contentRouter(instance),
    },
    web: {
      ...router(instance, 'newgate-web', app, 8080),
      ...officeRouters(instance),
      ...viewerRouter(instance),
    },
    keycloak: router(
      instance,
      'newgate-auth',
      `${auth} && (PathPrefix(\`/realms/newgate/\`) || PathPrefix(\`/resources/\`))`,
      8080,
    ),
    stalwart: {
      ...mailRouters(instance),
      ...autoconfigRouter(instance),
      ...router(instance, 'newgate-dav', `${dav} && (${davPaths})`, 8080, [
        'newgate-dav-rate',
        'newgate-dav-inflight',
        'newgate-dav-limit',
      ]),
      ...rateLimit('newgate-dav-rate', DAV_RATE, IPV6_SUBNET),
      ...inFlight('newgate-dav-inflight', DAV_REQUESTS, IPV6_SUBNET),
      // Les chemins portent le nom du compte et les identifiants des événements et des fiches.
      ...unobserved('newgate-dav'),
      ...bodyLimit('newgate-dav-limit'),
      // Découverte RFC 6764 depuis l'hôte de l'appli : renvoyée (301) vers l'hôte dav.
      ...router(
        instance,
        'newgate-dav-discovery',
        `${app} && (Path(\`/.well-known/caldav\`) || Path(\`/.well-known/carddav\`))`,
        8080,
        ['newgate-dav-discovery'],
      ),
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.regex':
        '^https://[^/]+/\\.well-known/(caldav|carddav)$',
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.replacement': `https://${instance.hosts.dav}/.well-known/$1`,
      'traefik.http.middlewares.newgate-dav-discovery.redirectregex.permanent': 'true',
    },
  };
}
