// API d'administration Keycloak, par le compte de service du client `newgate-admin` (identifiants
// client, rôles minimaux du realm). Les erreurs ne gardent que la méthode, le chemin et le statut.
import { AdminError } from './errors.ts';

export interface KeycloakUser {
  id: string;
  username?: string;
  attributes?: Record<string, string[]>;
  [key: string]: unknown;
}

/** Ce que create-tenant utilise de Keycloak. */
export interface KeycloakAdmin {
  findOrganization(alias: string): Promise<{ id: string; alias: string } | null>;
  members(orgId: string): Promise<KeycloakUser[]>;
  /** Remplace la représentation complète de l'utilisateur. */
  updateUser(user: KeycloakUser): Promise<void>;
  /** Utilisateur de ce nom exact (avec ses attributs), ou null. */
  findUserByUsername(username: string): Promise<KeycloakUser | null>;
}

/** Ce que account-disable et account-enable utilisent de Keycloak (D-119). */
export interface KeycloakAccounts {
  findUserByUsername(username: string): Promise<KeycloakUser | null>;
  setUserEnabled(id: string, enabled: boolean): Promise<void>;
  /** Tous les utilisateurs du realm, en représentation courte. */
  listUsers(): Promise<KeycloakUser[]>;
  /** Null si l'utilisateur n'existe plus. */
  getUser(id: string): Promise<KeycloakUser | null>;
  /** Ferme toutes les sessions de l'utilisateur. */
  logoutUser(id: string): Promise<void>;
}

export function createKeycloakAdmin(opts: {
  baseUrl: string;
  realm: string;
  clientId: string;
  clientSecret: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
}): KeycloakAdmin & KeycloakAccounts {
  const fetch = opts.fetch ?? ((url: string, init?: RequestInit) => globalThis.fetch(url, init));
  const base = opts.baseUrl.replace(/\/+$/, '');
  const realm = encodeURIComponent(opts.realm);
  // account.sh garde son verrou pendant l'appel : un Keycloak muet bloquerait une coupure urgente.
  const deadline = () => AbortSignal.timeout(15_000);
  let cached: { token: string; until: number } | null = null;

  async function token(): Promise<string> {
    if (cached !== null && cached.until > Date.now()) return cached.token;
    const response = await fetch(`${base}/realms/${realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: opts.clientId,
        client_secret: opts.clientSecret,
      }).toString(),
      signal: deadline(),
    });
    const body = (await response.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
    };
    if (!response.ok || typeof body.access_token !== 'string') {
      throw new AdminError(`jeton Keycloak refusé (HTTP ${String(response.status)})`);
    }
    const lifetime = typeof body.expires_in === 'number' ? body.expires_in : 60;
    cached = { token: body.access_token, until: Date.now() + Math.max(0, lifetime - 30) * 1000 };
    return cached.token;
  }

  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    return fetch(`${base}/admin/realms/${realm}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await token()}`,
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: deadline(),
    });
  }

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return read<T>(method, path, await send(method, path, body));
  }

  async function read<T>(method: string, path: string, response: Response): Promise<T> {
    const text = await response.text();
    if (!response.ok) {
      throw new AdminError(
        `Keycloak ${method} ${path.replace(/\?.*$/, '')} → HTTP ${String(response.status)}`,
      );
    }
    return (text === '' ? undefined : JSON.parse(text)) as T;
  }

  return {
    async findOrganization(alias) {
      // La recherche de Keycloak porte sur le nom et le domaine, pas sur l'alias : toute la liste
      // est parcourue, page par page, et filtrée ici.
      const PAGE = 100;
      for (let first = 0; ; first += PAGE) {
        const orgs = await call<{ id: string; alias: string }[]>(
          'GET',
          `/organizations?first=${String(first)}&max=${String(PAGE)}&briefRepresentation=true`,
        );
        const org = orgs.find((o) => o.alias === alias);
        if (org !== undefined) return { id: org.id, alias: org.alias };
        if (orgs.length < PAGE) return null;
      }
    },
    async members(orgId) {
      const members = await call<{ id: string }[]>(
        'GET',
        `/organizations/${encodeURIComponent(orgId)}/members?max=10000`,
      );
      // Représentations complètes : un PUT partiel effacerait d'autres champs.
      return Promise.all(
        members.map((m) => call<KeycloakUser>('GET', `/users/${encodeURIComponent(m.id)}`)),
      );
    },
    async updateUser(user) {
      await call('PUT', `/users/${encodeURIComponent(user.id)}`, user);
    },
    async setUserEnabled(id, enabled) {
      const path = `/users/${encodeURIComponent(id)}`;
      // Représentation complète, comme pour updateUser.
      const user = await call<KeycloakUser>('GET', path);
      await call('PUT', path, { ...user, enabled });
    },
    async listUsers() {
      const PAGE = 100;
      const users: KeycloakUser[] = [];
      for (let first = 0; ; first += PAGE) {
        const page = await call<KeycloakUser[]>(
          'GET',
          `/users?first=${String(first)}&max=${String(PAGE)}&briefRepresentation=true`,
        );
        users.push(...page);
        if (page.length < PAGE) return users;
      }
    },
    async getUser(id) {
      const path = `/users/${encodeURIComponent(id)}`;
      const response = await send('GET', path);
      return response.status === 404 ? null : read<KeycloakUser>('GET', path, response);
    },
    async logoutUser(id) {
      await call('POST', `/users/${encodeURIComponent(id)}/logout`);
    },
    async findUserByUsername(username) {
      const users = await call<KeycloakUser[]>(
        'GET',
        `/users?${new URLSearchParams({ username, exact: 'true', briefRepresentation: 'false' }).toString()}`,
      );
      return users.find((u) => u.username === username) ?? null;
    },
  };
}
