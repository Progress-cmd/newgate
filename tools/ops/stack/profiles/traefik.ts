// Profil d'exposition `traefik` : derrière un Traefik existant, sur le réseau externe de l'instance.
// Tous les routeurs sont sur l'entrée de l'instance, en TLS 1.3 avec HSTS. Sur l'hôte auth, seul le
// realm newgate et ses ressources sont routés : /admin et /realms/master donnent 404 (Traefik). Sur
// l'hôte dav, seule la liste blanche DAV atteint Stalwart (D-63, D-70) ; sur les hôtes autoconfig,
// seule la configuration des clients de mail (D-74).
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
    'traefik.http.routers.newgate-autoconfig.observability.accessLogs': 'false',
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
  // Messages et pièces jointes (D-77) : ces deux chemins seulement, l'API n'est pas sur cet hôte.
  const content =
    instance.mail === undefined || instance.hosts.content === undefined
      ? {}
      : {
          ...router(
            instance,
            'newgate-content',
            `Host(\`${instance.hosts.content}\`) && (PathPrefix(\`/m/\`) || PathPrefix(\`/a/\`))`,
            3000,
          ),
          'traefik.http.routers.newgate-content.observability.accessLogs': 'false',
        };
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
      'traefik.http.routers.newgate-api.observability.accessLogs': 'false',
      ...content,
    },
    web: router(instance, 'newgate-web', app, 8080),
    keycloak: router(
      instance,
      'newgate-auth',
      `${auth} && (PathPrefix(\`/realms/newgate/\`) || PathPrefix(\`/resources/\`))`,
      8080,
    ),
    stalwart: {
      ...mailRouters(instance),
      ...autoconfigRouter(instance),
      ...router(instance, 'newgate-dav', `${dav} && (${davPaths})`, 8080, ['newgate-dav-limit']),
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
