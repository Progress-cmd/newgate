// Profil d'exposition `traefik` : derrière un Traefik existant, sur le réseau externe de l'instance.
// Tous les routeurs sont sur l'entrée de l'instance, en TLS 1.3 avec HSTS. Sur l'hôte auth, seul le
// realm newgate et ses ressources sont routés : /admin et /realms/master donnent 404 (Traefik). Sur
// l'hôte dav, seule la liste blanche DAV atteint Stalwart (D-63, D-70).
import { DAV_PATHS } from '../../../devstack/stalwart.ts';
import type { Instance } from '../../instance.ts';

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
