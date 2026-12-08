// Profil d'exposition `traefik` : derrière un Traefik existant, sur le réseau externe de l'instance.
// Trois routeurs, tous sur l'entrée de l'instance, en TLS 1.3 avec HSTS. Sur l'hôte auth, seul le
// realm newgate et ses ressources sont routés : /admin et /realms/master donnent 404 (Traefik).
import type { Instance } from '../../instance.ts';

export type RoutedService = 'core' | 'web' | 'keycloak';
const HSTS = 'newgate-hsts';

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
    [`${r}.middlewares`]: `${HSTS}@docker`,
    [`${r}.service`]: name,
    [`traefik.http.services.${name}.loadbalancer.server.port`]: String(port),
  };
}

export function traefikLabels(instance: Instance): Record<RoutedService, Record<string, string>> {
  const app = `Host(\`${instance.hosts.app}\`)`;
  const auth = `Host(\`${instance.hosts.auth}\`)`;
  return {
    core: {
      ...router(instance, 'newgate-api', `${app} && PathPrefix(\`/api\`)`, 3000),
      // L'URL d'un téléchargement porte un ticket (D-46) : pas de journal d'accès de Traefik.
      'traefik.http.routers.newgate-api.observability.accessLogs': 'false',
    },
    web: {
      ...router(instance, 'newgate-web', app, 8080),
      [`traefik.http.middlewares.${HSTS}.headers.stsSeconds`]: String(instance.traefik.hstsSeconds),
      [`traefik.http.middlewares.${HSTS}.headers.stsIncludeSubdomains`]: 'false',
      [`traefik.http.middlewares.${HSTS}.headers.stsPreload`]: 'false',
    },
    keycloak: router(
      instance,
      'newgate-auth',
      `${auth} && (PathPrefix(\`/realms/newgate/\`) || PathPrefix(\`/resources/\`))`,
      8080,
    ),
  };
}
