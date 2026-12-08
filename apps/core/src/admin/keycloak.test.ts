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

  it('reports a refused token by its status only', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(json(401, { error: 'unauthorized_client', echo: 'dev-client-s3cret' })),
    );
    const keycloak = createKeycloakAdmin({ ...OPTS, fetch });
    const error: unknown = await keycloak.findOrganization('acme').catch((e: unknown) => e);
    expect(String(error)).toContain('401');
    expect(String(error)).not.toContain('s3cret');
  });
});
