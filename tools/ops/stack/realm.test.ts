// Realm de production (infra/services/keycloak/realm-prod.json), rendu pour l'instance.
import { readFileSync } from 'node:fs';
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
  defaultClientScopes?: string[];
  fullScopeAllowed?: boolean;
  redirectUris?: string[];
  webOrigins?: string[];
  attributes?: Record<string, string>;
}
const realm = JSON.parse(renderRealm(parseInstance(exampleInstance()), loadTemplates())) as {
  realm: string;
  registrationAllowed: boolean;
  rememberMe: boolean;
  ssoSessionIdleTimeout: number;
  ssoSessionMaxLifespan: number;
  ssoSessionIdleTimeoutRememberMe: number;
  ssoSessionMaxLifespanRememberMe: number;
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
  displayName: string;
  browserFlow?: string;
  authenticationFlows?: {
    alias: string;
    topLevel: boolean;
    authenticationExecutions: {
      authenticator?: string;
      flowAlias?: string;
      authenticatorFlow: boolean;
      requirement: string;
    }[];
  }[];
  components: Record<string, { config: Record<string, string[]> }[]>;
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

  it('requires a second factor from every user, at every login', () => {
    const otp = realm.requiredActions?.find((a) => a.alias === 'CONFIGURE_TOTP');
    expect(otp).toMatchObject({ enabled: true, defaultAction: true });
    // Pas l'OTP conditionnel du flux browser par défaut : supprimer son OTP ne suffit pas à s'en passer.
    const flows = realm.authenticationFlows ?? [];
    const browser = flows.find((f) => f.alias === realm.browserFlow);
    expect(browser?.topLevel).toBe(true);
    const forms = browser?.authenticationExecutions.find((e) => e.authenticatorFlow);
    const subflow = flows.find((f) => f.alias === forms?.flowAlias);
    expect(subflow?.authenticationExecutions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          authenticator: 'auth-username-password-form',
          requirement: 'REQUIRED',
        }),
        expect.objectContaining({ authenticator: 'auth-otp-form', requirement: 'REQUIRED' }),
      ]),
    );
    const all = flows.flatMap((f) => f.authenticationExecutions);
    expect(all.some((e) => e.requirement === 'CONDITIONAL')).toBe(false);
  });

  it('keeps a session 14 days idle and 30 days at most, only when the user asks for it (D-98)', () => {
    expect(realm.rememberMe).toBe(true);
    expect(realm.ssoSessionIdleTimeoutRememberMe).toBe(14 * 86_400);
    expect(realm.ssoSessionMaxLifespanRememberMe).toBe(30 * 86_400);
    // Case non cochée : valeurs écrites, pour ne pas dépendre des valeurs par défaut de Keycloak.
    expect(realm.ssoSessionIdleTimeout).toBe(30 * 60);
    expect(realm.ssoSessionMaxLifespan).toBe(10 * 3600);
  });

  it('gives the development realm the same session lifetimes', () => {
    const dev = JSON.parse(
      readFileSync(
        new URL('../../../infra/services/keycloak/realm-newgate.json', import.meta.url),
        'utf8',
      ),
    ) as typeof realm;
    for (const key of [
      'rememberMe',
      'ssoSessionIdleTimeout',
      'ssoSessionMaxLifespan',
      'ssoSessionIdleTimeoutRememberMe',
      'ssoSessionMaxLifespanRememberMe',
    ] as const) {
      expect(dev[key], key).toBe(realm[key]);
    }
  });

  it('names the production realm, and lets only an admin change an e-mail address', () => {
    expect(realm.displayName).not.toMatch(/dév|dev/i);
    const profile = JSON.parse(
      realm.components['org.keycloak.userprofile.UserProfileProvider']?.[0]?.config[
        'kc.user.profile.config'
      ]?.[0] ?? '{}',
    ) as { attributes: { name: string; permissions: { edit: string[] } }[] };
    const email = profile.attributes.find((a) => a.name === 'email');
    expect(email?.permissions.edit).toEqual(['admin']);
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
    expect(web?.fullScopeAllowed).toBe(false);
  });

  it('declares newgate-admin as a service account with a secret read from the environment', () => {
    const admin = realm.clients.find((c) => c.clientId === 'newgate-admin');
    expect(admin).toMatchObject({
      publicClient: false,
      serviceAccountsEnabled: true,
      standardFlowEnabled: false,
      secret: '${NEWGATE_ADMIN_CLIENT_SECRET}',
    });
    // Keycloak 26.8 : l'API d'administration exige l'audience de la portée kc-admin-api, et les
    // organisations ont leurs propres rôles.
    expect(admin?.defaultClientScopes).toEqual(['basic', 'kc-admin-api']);
    const roles = realm.users?.[0]?.clientRoles?.['realm-management'] ?? [];
    expect([...roles].sort()).toEqual(
      [
        'manage-users',
        'query-organizations',
        'query-users',
        'view-organizations',
        'view-users',
      ].sort(),
    );
  });
});
