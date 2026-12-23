// Configuration de l'interface pour le serveur Vite (dev et preview), lue dans les variables VITE_*
// (publiques : jamais de secret). Vite la sert en /config.json, comme l'image web en production (D-50).
// Ce module n'est jamais importé par l'interface : la version construite ne contient aucune URL.

import type { WebConfig } from './config.ts';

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

/** `true` ou `false` ; la pile de dev a le mail. */
function webmailOf(env: Env): boolean {
  const value = read(env, 'VITE_NEWGATE_WEBMAIL') ?? 'true';
  if (value !== 'true' && value !== 'false') {
    throw new Error('VITE_NEWGATE_WEBMAIL : true ou false attendu');
  }
  return value === 'true';
}

export function loadWebConfig(env: Env): WebConfig {
  return {
    oidcIssuer:
      httpsUrl(env, 'VITE_OIDC_ISSUER', 'https://auth.newgate.localhost/realms/newgate') ?? '',
    oidcClientId: read(env, 'VITE_OIDC_CLIENT_ID') ?? 'newgate-web',
    sourceUrl: httpsUrl(env, 'VITE_NEWGATE_SOURCE_URL') ?? null,
    contentOrigin:
      httpsUrl(env, 'VITE_NEWGATE_CONTENT_ORIGIN', 'https://content.newgate.localhost') ?? null,
    webmail: webmailOf(env),
  };
}

/** Origine de l'éditeur Office (D-85), pour la CSP seulement : l'interface la reçoit de l'API. */
export function loadOfficeOrigin(env: Env): string {
  const url = httpsUrl(env, 'VITE_NEWGATE_OFFICE_ORIGIN', 'https://office.newgate.localhost');
  return new URL(url ?? '').origin;
}
