import type { TenancyApi } from '@newgate/module-tenancy';
import {
  DatabaseQueryError,
  type ModuleDatabase,
  newId,
  parseTenantId,
  publishEvent,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { asc, count, eq, gt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { groups, users } from '../schema.ts';

export const IDENTITY_MODULE = 'identity';

export interface User {
  userId: string;
  tenantId: string;
  keycloakSub: string;
  email: string;
  displayName: string;
  status: 'active' | 'disabled';
  createdAt: string;
}

export interface Group {
  groupId: string;
  tenantId: string;
  name: string;
  createdAt: string;
}

/** Le tenant a atteint le nombre de membres autorisé par ses droits d'usage (entitlements.maxMembers). */
export class MemberLimitReachedError extends Error {
  readonly maxMembers: number;

  constructor(maxMembers: number) {
    super(`Nombre maximal de membres atteint (${String(maxMembers)})`);
    this.name = 'MemberLimitReachedError';
    this.maxMembers = maxMembers;
  }
}

/** Un utilisateur avec cet e-mail ou ce compte Keycloak existe déjà. */
export class DuplicateUserError extends Error {
  constructor() {
    super('Utilisateur déjà existant');
    this.name = 'DuplicateUserError';
  }
}

/** Un groupe de ce nom existe déjà dans le tenant. */
export class DuplicateGroupError extends Error {
  constructor() {
    super('Groupe déjà existant');
    this.name = 'DuplicateGroupError';
  }
}

export interface IdentityApi {
  createUser(
    tenantId: TenantId,
    input: { keycloakSub: string; email: string; displayName: string },
  ): Promise<User>;
  /**
   * Le compte lié à ce `sub` Keycloak dans le tenant, créé s'il n'existe pas (première requête
   * authentifiée, D-35). `DuplicateUserError` si le `sub` ou l'e-mail appartient à un autre compte.
   */
  ensureUser(
    tenantId: TenantId,
    input: { keycloakSub: string; email: string; displayName: string },
  ): Promise<User>;
  getUser(tenantId: TenantId, userId: string): Promise<User | null>;
  getUserBySub(tenantId: TenantId, keycloakSub: string): Promise<User | null>;
  /**
   * Désactive ou rétablit un compte ; null s'il n'est pas dans ce tenant. Rétablir reprend une place :
   * `MemberLimitReachedError` si le tenant est plein. Sans changement, aucun événement.
   */
  setUserStatus(tenantId: TenantId, userId: string, status: User['status']): Promise<User | null>;
  listUsers(
    tenantId: TenantId,
    opts: { after?: string; limit: number },
  ): Promise<{ items: User[]; next: string | null }>;
  createGroup(tenantId: TenantId, input: { name: string }): Promise<Group>;
  listGroups(tenantId: TenantId): Promise<Group[]>;
}

const createUserSchema = z
  .object({
    keycloakSub: z.string().min(1).max(255),
    // Aussi permissif que Keycloak (IDN, « a&b@… ») : l'adresse vient du jeton, pas d'un formulaire.
    email: z
      .string()
      .trim()
      .max(320)
      .regex(/^[^\s@]+@[^\s@]+$/),
    displayName: z.string().trim().min(1).max(200),
  })
  .strict();
const listSchema = z
  .object({ after: z.uuid().optional(), limit: z.number().int().min(1).max(100) })
  .strict();
const groupSchema = z.object({ name: z.string().trim().min(1).max(200) }).strict();
const idSchema = z.uuid();

type UserRow = typeof users.$inferSelect;
type GroupRow = typeof groups.$inferSelect;

const toUser = (r: UserRow): User => ({
  userId: r.userId,
  tenantId: r.tenantId,
  keycloakSub: r.keycloakSub,
  email: r.email,
  displayName: r.displayName,
  status: r.status === 'disabled' ? 'disabled' : 'active',
  createdAt: r.createdAt.toISOString(),
});

const toGroup = (r: GroupRow): Group => ({
  groupId: r.groupId,
  tenantId: r.tenantId,
  name: r.name,
  createdAt: r.createdAt.toISOString(),
});

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof DatabaseQueryError && error.sqlState === '23505';

export function createIdentityModule(deps: {
  db: ModuleDatabase;
  tenancy: Pick<TenancyApi, 'getEntitlements'>;
}): IdentityApi {
  const { db, tenancy } = deps;

  async function findUser(tenantId: TenantId, where: 'userId' | 'keycloakSub', value: string) {
    const id = parseTenantId(tenantId);
    return db.withTenant(id, async (tx) => {
      const rows = await tx.select().from(users).where(eq(users[where], value));
      const row = rows[0];
      return row === undefined ? null : toUser(row);
    });
  }

  /** Sérialise les prises de place d'un même tenant : le comptage et l'écriture restent cohérents. */
  async function lockMembers(tx: TenantDb, tenantId: TenantId): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('identity.users'), hashtext(${tenantId}))`,
    );
  }

  async function requireFreeSeat(tx: TenantDb, maxMembers: number): Promise<void> {
    const [active] = await tx.select({ n: count() }).from(users).where(eq(users.status, 'active'));
    if ((active?.n ?? 0) >= maxMembers) throw new MemberLimitReachedError(maxMembers);
  }

  async function createUser(
    tenantId: TenantId,
    input: { keycloakSub: string; email: string; displayName: string },
  ): Promise<User> {
    const id = parseTenantId(tenantId);
    const data = createUserSchema.parse(input);
    const { maxMembers } = await tenancy.getEntitlements(id);
    try {
      return await db.withTenant(id, async (tx) => {
        await lockMembers(tx, id);
        // Compte déjà créé (première requête concurrente) : signalé avant le comptage des membres,
        // sinon un tenant plein répondrait « limite atteinte » à son propre membre.
        const [already] = await tx
          .select({ userId: users.userId })
          .from(users)
          .where(eq(users.keycloakSub, data.keycloakSub));
        if (already !== undefined) throw new DuplicateUserError();
        await requireFreeSeat(tx, maxMembers);
        const [row] = await tx
          .insert(users)
          .values({ userId: newId(), tenantId: id, ...data })
          .returning();
        if (row === undefined) throw new Error("insertion de l'utilisateur sans résultat");
        await publishEvent(tx, IDENTITY_MODULE, {
          type: 'identity.user.created',
          payload: { userId: row.userId },
        });
        return toUser(row);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new DuplicateUserError();
      throw error;
    }
  }

  return {
    createUser,

    async ensureUser(tenantId, input) {
      const existing = await findUser(tenantId, 'keycloakSub', input.keycloakSub);
      if (existing !== null) return existing;
      try {
        return await createUser(tenantId, input);
      } catch (error) {
        if (!(error instanceof DuplicateUserError)) throw error;
        // Création concurrente du même compte : on relit. Sinon le sub ou l'e-mail est pris ailleurs.
        const created = await findUser(tenantId, 'keycloakSub', input.keycloakSub);
        if (created === null) throw error;
        return created;
      }
    },

    getUser: (tenantId, userId) =>
      idSchema.safeParse(userId).success
        ? findUser(tenantId, 'userId', userId)
        : Promise.resolve(null),

    getUserBySub: (tenantId, keycloakSub) => findUser(tenantId, 'keycloakSub', keycloakSub),

    async setUserStatus(tenantId, userId, status) {
      const id = parseTenantId(tenantId);
      if (!idSchema.safeParse(userId).success) return null;
      const { maxMembers } = await tenancy.getEntitlements(id);
      return db.withTenant(id, async (tx) => {
        await lockMembers(tx, id);
        const [current] = await tx.select().from(users).where(eq(users.userId, userId));
        if (current === undefined) return null;
        if (current.status === status) return toUser(current);
        if (status === 'active') await requireFreeSeat(tx, maxMembers);
        await tx.update(users).set({ status }).where(eq(users.userId, userId));
        await publishEvent(tx, IDENTITY_MODULE, {
          type: status === 'active' ? 'identity.user.enabled' : 'identity.user.disabled',
          payload: { userId: current.userId },
        });
        return toUser({ ...current, status });
      });
    },

    async listUsers(tenantId, opts) {
      const id = parseTenantId(tenantId);
      const { after, limit } = listSchema.parse(opts);
      const rows = await db.withTenant(id, (tx) =>
        tx
          .select()
          .from(users)
          .where(after === undefined ? undefined : gt(users.userId, after))
          .orderBy(asc(users.userId))
          .limit(limit + 1),
      );
      const items = rows.slice(0, limit).map(toUser);
      const last = items.at(-1);
      return { items, next: rows.length > limit && last !== undefined ? last.userId : null };
    },

    async createGroup(tenantId, input) {
      const id = parseTenantId(tenantId);
      const data = groupSchema.parse(input);
      try {
        return await db.withTenant(id, async (tx) => {
          const [row] = await tx
            .insert(groups)
            .values({ groupId: newId(), tenantId: id, name: data.name })
            .returning();
          if (row === undefined) throw new Error('insertion du groupe sans résultat');
          await publishEvent(tx, IDENTITY_MODULE, {
            type: 'identity.group.created',
            payload: { groupId: row.groupId },
          });
          return toGroup(row);
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw new DuplicateGroupError();
        throw error;
      }
    },

    async listGroups(tenantId) {
      const id = parseTenantId(tenantId);
      const rows = await db.withTenant(id, (tx) =>
        tx.select().from(groups).orderBy(asc(groups.name)),
      );
      return rows.map(toGroup);
    },
  };
}
