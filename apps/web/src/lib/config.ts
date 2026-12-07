// Configuration de l'interface web, lue au build dans les variables VITE_* (publiques : jamais de secret).

export interface WebConfig {
  /** Émetteur OIDC (realm Keycloak). */
  oidcIssuer: string;
  /** Client OIDC public de l'interface. */
  oidcClientId: string;
  /** URL du dépôt public du code source (AGPL §13), ou null tant qu'il n'est pas ouvert. */
  sourceUrl: string | null;
}

type Env = Readonly<Record<string, unknown>>;

function read(env: Env, name: string): string | undefined {
  const value = env[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function httpsUrl(env: Env, name: string, fallback?: string): string | undefined {
  const value = read(env, name) ?? fallback;
  if (value === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} : URL invalide`);
  }
  if (url.protocol !== 'https:') throw new Error(`${name} : URL https:// attendue`);
  return value;
}

export function loadWebConfig(env: Env = import.meta.env): WebConfig {
  return {
    oidcIssuer:
      httpsUrl(env, 'VITE_OIDC_ISSUER', 'https://auth.newgate.localhost/realms/newgate') ?? '',
    oidcClientId: read(env, 'VITE_OIDC_CLIENT_ID') ?? 'newgate-web',
    sourceUrl: httpsUrl(env, 'VITE_NEWGATE_SOURCE_URL') ?? null,
  };
}
