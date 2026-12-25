// admin account-disable et account-enable (D-119) : la part de Keycloak et de NewGate. Le mail, l'agenda et
// les contacts sont coupés ensuite par core, seul à pouvoir signer pour Stalwart (D-69) : account.sh
// enchaîne les deux.
import {
  DuplicateUserError,
  type IdentityApi,
  MemberLimitReachedError,
  type User,
} from '@newgate/module-identity';
import { TenantNotFoundError } from '@newgate/module-tenancy';
import { parseTenantId, type TenantId } from '@newgate/platform';
import { ZodError } from 'zod';
import { AdminError } from './errors.ts';
import type { KeycloakAccounts, KeycloakUser } from './keycloak.ts';
import { ATTRIBUTE } from './tenant.ts';

export interface AccountDeps {
  keycloak: KeycloakAccounts;
  identity: Pick<IdentityApi, 'ensureUser' | 'getUserBySub' | 'setUserStatus'>;
  /**
   * Tenant du compte lié à ce `sub`, unique sur l'instance (D-20) ; null sans compte. Lu dans la base :
   * l'attribut de Keycloak a pu être retiré ou réécrit, et le compte passerait pour absent.
   */
  tenantOf(sub: string): Promise<TenantId | null>;
}

export interface AccountResult {
  /** Compte NewGate ; null si la personne n'en a pas, ou si on n'a pas pu le lire (voir `failures`). */
  user: User | null;
  /** Étapes en échec, dites à l'administrateur ; vide si tout est fait. */
  failures: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function findPerson(deps: AccountDeps, username: string): Promise<KeycloakUser> {
  // Keycloak garde les noms en minuscules. Un compte de service n'est pas une personne : couper celui des
  // commandes d'administration les arrêterait toutes.
  const name = username.trim().toLowerCase();
  const person = name.startsWith('service-account-')
    ? null
    : await deps.keycloak.findUserByUsername(name);
  if (person === null) throw new AdminError('nom de connexion inconnu dans Keycloak');
  return person;
}

async function findUser(deps: AccountDeps, person: KeycloakUser): Promise<User | null> {
  const tenantId = await deps.tenantOf(person.id);
  return tenantId === null ? null : deps.identity.getUserBySub(tenantId, person.id);
}

/**
 * Compte que la première requête de la personne créerait (D-35) : son jeton vaut encore quelques minutes,
 * assez pour créer un compte actif et un mot de passe d'application. Le créer ici permet de le couper.
 * Null si cette requête serait refusée de toute façon.
 */
async function claimUser(deps: AccountDeps, person: KeycloakUser): Promise<User | null> {
  const tenant = person.attributes?.[ATTRIBUTE]?.[0];
  if (tenant === undefined || !UUID.test(tenant)) return null;
  const text = (key: string) => (typeof person[key] === 'string' ? person[key] : '');
  const email = text('email');
  const name = `${text('firstName')} ${text('lastName')}`.trim();
  try {
    return await deps.identity.ensureUser(parseTenantId(tenant), {
      keycloakSub: person.id,
      email,
      displayName: (name === '' ? email : name).slice(0, 200),
    });
  } catch (error) {
    const refused = [MemberLimitReachedError, DuplicateUserError, TenantNotFoundError, ZodError];
    if (refused.some((type) => error instanceof type)) return null;
    throw error;
  }
}

export async function disableAccount(deps: AccountDeps, username: string): Promise<AccountResult> {
  const person = await findPerson(deps, username);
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
  // Lu après Keycloak : plus aucun jeton neuf ne peut créer de compte.
  let user: User | null = null;
  await attempt('compte non désactivé dans NewGate', async () => {
    user = (await findUser(deps, person)) ?? (await claimUser(deps, person));
    if (user === null) return;
    await deps.identity.setUserStatus(parseTenantId(user.tenantId), user.userId, 'disabled');
  });
  return { user, failures };
}

export async function enableAccount(deps: AccountDeps, username: string): Promise<AccountResult> {
  const person = await findPerson(deps, username);
  const user = await findUser(deps, person);
  if (user === null) {
    await deps.keycloak.setUserEnabled(person.id, true);
    return { user, failures: [] };
  }
  const tenantId = parseTenantId(user.tenantId);
  // NewGate d'abord : si l'organisation est pleine, rien ne se rouvre.
  try {
    await deps.identity.setUserStatus(tenantId, user.userId, 'active');
  } catch (error) {
    if (!(error instanceof MemberLimitReachedError)) throw error;
    throw new AdminError(
      `l'organisation a déjà ses ${String(error.maxMembers)} membres : le compte reste coupé`,
    );
  }
  try {
    await deps.keycloak.setUserEnabled(person.id, true);
  } catch (error) {
    // Pas de retour à moitié : l'état d'avant, sa place rendue.
    await deps.identity.setUserStatus(tenantId, user.userId, user.status);
    throw error;
  }
  return { user, failures: [] };
}

/** Un compte NewGate, tel que le rattrapage le compare à Keycloak. */
export interface KnownAccount {
  tenantId: TenantId;
  userId: string;
  sub: string;
  status: User['status'];
}

/** Compte mail encore ouvert, ou dont la coupure n'est pas finie dans Stalwart. */
export interface OpenMailAccount {
  tenantId: TenantId;
  userId: string;
  cutPending: boolean;
}

export interface SyncResult {
  /** Comptes marqués par ce passage. */
  marked: string[];
  /** Comptes dont core doit couper le mail. */
  toCut: { tenantId: TenantId; userId: string }[];
  failures: string[];
}

/**
 * Rattrapage (D-119) : un compte désactivé ou supprimé dans Keycloak seul est marqué « désactivé » dans
 * NewGate, et toute coupure du mail restée en route est redemandée. Il ne rétablit jamais un compte.
 */
export async function syncAccounts(deps: {
  keycloak: Pick<KeycloakAccounts, 'listUsers' | 'getUser'>;
  identity: Pick<IdentityApi, 'setUserStatus'>;
  accounts: readonly KnownAccount[];
  openMail: readonly OpenMailAccount[];
}): Promise<SyncResult> {
  const { keycloak, identity, accounts, openMail } = deps;
  const failures: string[] = [];
  const marked: string[] = [];
  const disabled = new Set(accounts.filter((a) => a.status === 'disabled').map((a) => a.userId));
  try {
    if (accounts.length > 0) {
      const people = new Map((await keycloak.listUsers()).map((user) => [user.id, user]));
      // Realm vide, neuf ou d'une autre instance : ce n'est pas tout le monde qui est parti.
      if (!accounts.some(({ sub }) => people.has(sub))) {
        throw new AdminError('Keycloak ne connaît aucun des comptes de NewGate : rien n’est coupé');
      }
      for (const { sub, tenantId, userId, status } of accounts) {
        if (status === 'disabled') continue;
        const listed = people.get(sub);
        if (listed !== undefined && listed.enabled !== false) continue;
        // Chaque compte compte : l'échec de l'un n'empêche pas les suivants.
        try {
          // Relu seul : une page a pu se décaler, ou le compte revenir pendant la lecture.
          const person = await keycloak.getUser(sub);
          if (person !== null && person.enabled !== false) continue;
          await identity.setUserStatus(tenantId, userId, 'disabled');
          disabled.add(userId);
          marked.push(userId);
        } catch (error) {
          const why = error instanceof AdminError ? error.message : 'état non écrit dans NewGate';
          failures.push(`${userId} : non coupé (${why})`);
        }
      }
    }
  } catch (error) {
    failures.push(
      error instanceof AdminError
        ? error.message
        : 'comparaison impossible : Keycloak ne répond pas',
    );
  }
  const toCut = openMail
    .filter(({ userId, cutPending }) => cutPending || disabled.has(userId))
    .map(({ tenantId, userId }) => ({ tenantId, userId }));
  return { marked, toCut, failures };
}
