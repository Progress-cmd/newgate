// admin account-disable et account-enable (D-119) : la part de Keycloak et de NewGate. Le mail, l'agenda et
// les contacts sont coupés ensuite par core, seul à pouvoir signer pour Stalwart (D-69) : account.sh
// enchaîne les deux.
import { type IdentityApi, MemberLimitReachedError, type User } from '@newgate/module-identity';
import { parseTenantId } from '@newgate/platform';
import { AdminError } from './errors.ts';
import type { KeycloakAccounts, KeycloakUser } from './keycloak.ts';
import { ATTRIBUTE } from './tenant.ts';

export interface AccountDeps {
  keycloak: KeycloakAccounts;
  identity: Pick<IdentityApi, 'getUserBySub' | 'setUserStatus'>;
}

export interface AccountResult {
  /** Compte NewGate ; null si la personne n'en a pas (jamais connectée). */
  user: User | null;
  /** Étapes en échec, dites à l'administrateur ; vide si tout est fait. */
  failures: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function find(
  deps: AccountDeps,
  username: string,
): Promise<{ person: KeycloakUser; user: User | null }> {
  // Keycloak garde les noms en minuscules. Un compte de service n'est pas une personne : couper celui des
  // commandes d'administration les arrêterait toutes.
  const name = username.trim().toLowerCase();
  const person = name.startsWith('service-account-')
    ? null
    : await deps.keycloak.findUserByUsername(name);
  if (person === null) throw new AdminError('nom de connexion inconnu dans Keycloak');
  const tenant = person.attributes?.[ATTRIBUTE]?.[0];
  const user =
    tenant === undefined || !UUID.test(tenant)
      ? null
      : await deps.identity.getUserBySub(parseTenantId(tenant), person.id);
  return { person, user };
}

export async function disableAccount(deps: AccountDeps, username: string): Promise<AccountResult> {
  const { person, user } = await find(deps, username);
  const failures: string[] = [];
  const attempt = async (step: string, action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      failures.push(error instanceof AdminError ? `${step} : ${error.message}` : step);
    }
  };
  // Chaque coupure compte : l'échec de l'une n'empêche pas les suivantes.
  await attempt('compte non désactivé dans Keycloak', () =>
    deps.keycloak.setUserEnabled(person.id, false),
  );
  await attempt('sessions Keycloak non fermées', () => deps.keycloak.logoutUser(person.id));
  if (user !== null) {
    await attempt('compte non désactivé dans NewGate', () =>
      deps.identity.setUserStatus(parseTenantId(user.tenantId), user.userId, 'disabled'),
    );
  }
  return { user, failures };
}

export async function enableAccount(deps: AccountDeps, username: string): Promise<AccountResult> {
  const { person, user } = await find(deps, username);
  if (user !== null) {
    // NewGate d'abord : si l'organisation est pleine, rien ne se rouvre.
    try {
      await deps.identity.setUserStatus(parseTenantId(user.tenantId), user.userId, 'active');
    } catch (error) {
      if (!(error instanceof MemberLimitReachedError)) throw error;
      throw new AdminError(
        `l'organisation a déjà ses ${String(error.maxMembers)} membres : le compte reste coupé`,
      );
    }
  }
  await deps.keycloak.setUserEnabled(person.id, true);
  return { user, failures: [] };
}
