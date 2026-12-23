// Configuration de l'interface web, lue au démarrage dans /config.json (D-50) : servie par l'image web
// (variables d'environnement du conteneur) ou par Vite en dev. Valeurs publiques : jamais de secret.

export interface WebConfig {
  /** Émetteur OIDC (realm Keycloak). */
  oidcIssuer: string;
  /** Client OIDC public de l'interface. */
  oidcClientId: string;
  /** URL du dépôt public du code source (AGPL §13), ou null tant qu'il n'est pas ouvert. */
  sourceUrl: string | null;
  /** Origine de contenu : messages du webmail (D-77) et aperçus (D-94) ; null : ni l'un ni l'autre. */
  contentOrigin: string | null;
  /** L'instance a un webmail : une origine de contenu seule ne le dit pas, la visionneuse en a une aussi. */
  webmail: boolean;
}

const SOURCE = '/config.json';

function httpsUrl(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new Error(`${SOURCE} : ${name} absent`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${SOURCE} : ${name} n'est pas une URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`${SOURCE} : ${name} doit être en https://`);
  return value;
}

/** Valide le contenu de /config.json ; l'erreur nomme la clé, jamais la valeur. */
export function parseWebConfig(raw: unknown): WebConfig {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${SOURCE} : objet JSON attendu`);
  }
  const record = raw as Record<string, unknown>;
  const clientId = record.oidcClientId;
  if (typeof clientId !== 'string' || clientId === '') {
    throw new Error(`${SOURCE} : oidcClientId absent`);
  }
  const source = record.sourceUrl;
  const content = record.contentOrigin;
  const webmail = record.webmail === undefined ? false : record.webmail;
  if (typeof webmail !== 'boolean') throw new Error(`${SOURCE} : webmail doit être un booléen`);
  return {
    oidcIssuer: httpsUrl(record.oidcIssuer, 'oidcIssuer'),
    oidcClientId: clientId,
    sourceUrl: source === undefined || source === '' ? null : httpsUrl(source, 'sourceUrl'),
    contentOrigin:
      content === undefined || content === ''
        ? null
        : new URL(httpsUrl(content, 'contentOrigin')).origin,
    webmail,
  };
}

type FetchConfig = (url: string, init?: RequestInit) => Promise<Response>;

/** Lit /config.json sans cache : un changement de configuration ne demande qu'un rechargement. */
export async function fetchWebConfig(
  fetchFn: FetchConfig = (url, init) => fetch(url, init),
): Promise<WebConfig> {
  const response = await fetchFn(SOURCE, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${SOURCE} : statut ${String(response.status)}`);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new Error(`${SOURCE} : JSON invalide`);
  }
  return parseWebConfig(raw);
}
