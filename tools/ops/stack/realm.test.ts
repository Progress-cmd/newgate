// Realm de production (infra/services/keycloak/realm-prod.json), rendu pour l'instance.
import { describe, expect, it } from 'vitest';
import { parseInstance } from '../instance.ts';
import { exampleInstance } from './fixtures.ts';
import { loadTemplates, renderRealm } from './render.ts';

interface Client {
  clientId: string;
  publicClient?: boolean;
  directAccessGrantsEnabled?: boolean;
  serviceAccountsEnabled?: boolean;
  standardFlowEnabled?: boolean;
  implicitFlowEnabled?: boolean;
  secret?: string;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
}
const realm = JSON.parse(renderRealm(parseInstance(exampleInstance()), loadTemplates())) as {
  realm: string;
  registrationAllowed: boolean;
  bruteForceProtected: boolean;
  passwordPolicy: string;
  sslRequired: string;
  clients: Client[];
  users?: {
    username: string;
    serviceAccountClientId?: string;
    clientRoles?: Record<string, string[]>;
  }[];
  requiredActions?: { alias: string; enabled: boolean; defaultAction: boolean }[];
};

describe('realm-prod.json', () => {
  it('closes registration and protects against brute force', () => {
    expect(realm.realm).toBe('newgate');
    expect(realm.registrationAllowed).toBe(false);
    expect(realm.bruteForceProtected).toBe(true);
    // external : HTTP accepté des seules adresses privées (appels internes d'admin) ; TLS par Traefik.
    expect(realm.sslRequired).toBe('external');
    const length = /length\((\d+)\)/.exec(realm.passwordPolicy)?.[1];
    expect(Number(length)).toBeGreaterThanOrEqual(12);
  });

  it('requires a second factor from every user', () => {
    const otp = realm.requiredActions?.find((a) => a.alias === 'CONFIGURE_TOTP');
    expect(otp).toMatchObject({ enabled: true, defaultAction: true });
  });

  it('has no direct grant anywhere, nor implicit flow', () => {
    for (const client of realm.clients) {
      expect(client.directAccessGrantsEnabled, client.clientId).toBe(false);
      expect(client.implicitFlowEnabled ?? false, client.clientId).toBe(false);
    }
  });

  it('holds no user but the service account of newgate-admin', () => {
    expect(realm.users?.map((u) => u.username)).toEqual(['service-account-newgate-admin']);
    expect(realm.users?.[0]?.serviceAccountClientId).toBe('newgate-admin');
  });

  it('redirects the web client only to https://<app>/', () => {
    const web = realm.clients.find((c) => c.clientId === 'newgate-web');
    expect(web?.publicClient).toBe(true);
    expect(web?.redirectUris).toEqual(['https://newgate.example.org/*']);
    expect(web?.webOrigins).toEqual(['https://newgate.example.org']);
    expect(web?.attributes?.['post.logout.redirect.uris']).toBe('https://newgate.example.org/*');
    expect(web?.attributes?.['pkce.code.challenge.method']).toBe('S256');
  });

  it('declares newgate-admin as a service account with a secret read from the environment', () => {
    const admin = realm.clients.find((c) => c.clientId === 'newgate-admin');
    expect(admin).toMatchObject({
      publicClient: false,
      serviceAccountsEnabled: true,
      standardFlowEnabled: false,
      secret: '${NEWGATE_ADMIN_CLIENT_SECRET}',
    });
    const roles = realm.users?.[0]?.clientRoles?.['realm-management'] ?? [];
    expect(roles).toEqual(expect.arrayContaining(['view-users', 'manage-users']));
    expect(roles).not.toContain('realm-admin');
    expect(roles).not.toContain('manage-realm');
  });
});
