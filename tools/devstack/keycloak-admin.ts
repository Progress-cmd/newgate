// API d'administration Keycloak de la pile de dev (realm master, compte admin de développement).
import { fetch } from 'undici';
import { publicUrl } from './dev-env.ts';
import { devAgent } from './http.ts';

const ADMIN = {
  username: 'admin',
  password: process.env.NEWGATE_KEYCLOAK_ADMIN_PASSWORD ?? 'dev-keycloak-admin-password',
};

async function adminToken(): Promise<string> {
  const response = await fetch(publicUrl('auth', '/realms/master/protocol/openid-connect/token'), {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'password',
      client_id: 'admin-cli',
      username: ADMIN.username,
      password: ADMIN.password,
    }),
    dispatcher: devAgent(),
  });
  const body = (await response.json()) as { access_token?: unknown };
  if (!response.ok || typeof body.access_token !== 'string') {
    throw new Error(`jeton d'administration Keycloak refusé (HTTP ${String(response.status)})`);
  }
  return body.access_token;
}

/**
 * Appel de l'API d'administration (`path` relatif à /admin/realms). Renvoie le JSON de la réponse,
 * ou `undefined` pour une réponse vide (204, 201).
 */
export async function keycloakAdmin<T = unknown>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch(publicUrl('auth', `/admin/realms${path}`), {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${await adminToken()}`,
      accept: 'application/json',
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    dispatcher: devAgent(),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Keycloak ${init.method ?? 'GET'} ${path} → HTTP ${String(response.status)} ${text}`,
    );
  }
  return (text === '' ? undefined : JSON.parse(text)) as T;
}
