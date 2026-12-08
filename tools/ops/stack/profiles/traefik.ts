// Profil d'exposition `traefik` : derrière un Traefik existant, sur le réseau externe de l'instance.
// Trois routeurs, tous sur l'entrée de l'instance, en TLS 1.3 avec HSTS. Sur l'hôte auth, seul le
// realm newgate et ses ressources sont routés : /admin et /realms/master donnent 404 (Traefik).
import type { Instance } from '../../instance.ts';

export type RoutedService = 'core' | 'web' | 'keycloak';
function router(
  instance: Instance,
  name: string,
  rule: string,
  port: number,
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
    [`${r}.middlewares`]: `${name}-hsts@docker`,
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
  return {
    core: {
      // /health/ready : la sonde de la supervision (Uptime Kuma) atteint core, pas web.
      ...router(
        instance,
        'newgate-api',
        `${app} && (PathPrefix(\`/api/\`) || Path(\`/health/ready\`))`,
        3000,
      ),
      // L'URL d'un téléchargement porte un ticket (D-46) : pas de journal d'accès de Traefik.
      'traefik.http.routers.newgate-api.observability.accessLogs': 'false',
    },
    web: router(instance, 'newgate-web', app, 8080),
    keycloak: router(
      instance,
      'newgate-auth',
      `${auth} && (PathPrefix(\`/realms/newgate/\`) || PathPrefix(\`/resources/\`))`,
      8080,
    ),
  };
}
