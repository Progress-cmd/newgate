// Client d'administration Keycloak par compte de service (identifiants client), sans secret dans les erreurs.
import { describe, expect, it, vi } from 'vitest';
import { createKeycloakAdmin } from './keycloak.ts';

const OPTS = {
  baseUrl: 'http://keycloak:8080',
  realm: 'newgate',
  clientId: 'newgate-admin',
  clientSecret: 'dev-client-s3cret',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('keycloak admin client', () => {
  it('takes a client-credentials token from the realm, then calls the admin API with it', async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      const target = url;
      if (target.endsWith('/realms/newgate/protocol/openid-connect/token')) {
        const body = new URLSearchParams(init?.body as string);
        expect(body.get('grant_type')).toBe('client_credentials');
        expect(body.get('client_id')).toBe('newgate-admin');
        expect(body.get('client_secret')).toBe('dev-client-s3cret');
        return Promise.resolve(json(200, { access_token: 'tok', expires_in: 300 }));
      }
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer tok');
      if (target.includes('/organizations?')) {
        return Promise.resolve(
          json(200, [
            { id: 'o1', alias: 'acme-corp' },
            { id: 'o2', alias: 'acme' },
          ]),
        );
      }
      return Promise.resolve(json(404, {}));
    });
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    expect(await keycloak.findOrganization('acme')).toEqual({ id: 'o2', alias: 'acme' });
    expect(await keycloak.findOrganization('globex')).toBeNull();
    // Un seul jeton pour les deux appels.
    expect(fetch.mock.calls.filter(([u]) => u.endsWith('/token'))).toHaveLength(1);
  });

  it('gives up on a Keycloak that does not answer (D-119)', async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      expect(init?.signal, url).toBeInstanceOf(AbortSignal);
      return Promise.resolve(json(200, url.endsWith('/token') ? { access_token: 'tok' } : []));
    });
    await createKeycloakAdmin({ ...OPTS, fetch }).listUsers();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('finds an organization by alias even when neither its name nor its domain contains it', async () => {
    // Comme Keycloak : `search` porte sur le nom, et la liste vient par pages (first, max).
    const orgs = [
      ...Array.from({ length: 250 }, (_, i) => ({
        id: `x${String(i)}`,
        name: `Org ${String(i)}`,
        alias: `org-${String(i)}`,
      })),
      { id: 'o3', name: 'Famille Haspot', alias: 'maison' },
    ];
    const fetch = vi.fn((url: string) => {
      if (url.endsWith('/token')) {
        return Promise.resolve(json(200, { access_token: 'tok', expires_in: 300 }));
      }
      const u = new URL(url);
      if (!u.pathname.endsWith('/organizations')) return Promise.resolve(json(404, {}));
      const search = u.searchParams.get('search');
      const first = Number(u.searchParams.get('first') ?? '0');
      const max = Math.min(Number(u.searchParams.get('max') ?? '10'), 100);
      const matching = orgs.filter((o) => search === null || o.name.includes(search));
      return Promise.resolve(json(200, matching.slice(first, first + max)));
    });
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    expect(await keycloak.findOrganization('maison')).toEqual({ id: 'o3', alias: 'maison' });
    expect(await keycloak.findOrganization('org-249')).toEqual({ id: 'x249', alias: 'org-249' });
    expect(await keycloak.findOrganization('absente')).toBeNull();
  });

  it('reports a refused token by its status only', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(json(401, { error: 'unauthorized_client', echo: 'dev-client-s3cret' })),
    );
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    const error: unknown = await keycloak.findOrganization('acme').catch((e: unknown) => e);
    expect(String(error)).toContain('401');
    expect(String(error)).not.toContain('s3cret');
  });

  it('finds a user by exact username, with its attributes, or null', async () => {
    const fetch = vi.fn((url: string) => {
      if (url.endsWith('/token')) return Promise.resolve(json(200, { access_token: 'tok' }));
      const query = new URL(url).searchParams;
      expect(query.get('exact')).toBe('true');
      expect(query.get('briefRepresentation')).toBe('false');
      return Promise.resolve(
        json(
          200,
          query.get('username') === 'alice'
            ? [{ id: 'kc-alice', username: 'alice', attributes: { newgate_tenant_id: ['t'] } }]
            : [],
        ),
      );
    });
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    expect(await keycloak.findUserByUsername('alice')).toMatchObject({
      id: 'kc-alice',
      attributes: { newgate_tenant_id: ['t'] },
    });
    expect(await keycloak.findUserByUsername('bob')).toBeNull();
  });

  it('disables a user from its complete representation, then closes its sessions', async () => {
    const calls: string[] = [];
    const complete = { id: 'k1', username: 'alice', enabled: true, email: 'alice@acme.test' };
    const fetch = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith('/token')) {
        return Promise.resolve(json(200, { access_token: 'tok', expires_in: 300 }));
      }
      const call = `${init?.method ?? 'GET'} ${new URL(url).pathname.replace('/admin/realms/newgate', '')}`;
      calls.push(`${call} ${typeof init?.body === 'string' ? init.body : ''}`.trim());
      return Promise.resolve(
        call === 'GET /users/k1' ? json(200, complete) : new Response(null, { status: 204 }),
      );
    });
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    await keycloak.setUserEnabled('k1', false);
    await keycloak.logoutUser('k1');
    expect(calls).toEqual([
      'GET /users/k1',
      // Une représentation partielle effacerait d'autres champs.
      `PUT /users/k1 ${JSON.stringify({ ...complete, enabled: false })}`,
      'POST /users/k1/logout',
    ]);
  });
});
