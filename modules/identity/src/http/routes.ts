// Routes HTTP du module identity, montées sous /api/v1 par apps/core.
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import {
  entitlementsSchema,
  TENANT_KINDS,
  type TenancyApi,
  type Tenant,
} from '@newgate/module-tenancy';
import type { FastifyRequest } from 'fastify';
import {
  type AnyFastifyInstance,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z, ZodError } from 'zod';
import {
  DuplicateUserError,
  type IdentityApi,
  MemberLimitReachedError,
  type User,
} from '../application/identity.ts';

/** Contrat de GET /me : ni `keycloakSub`, ni nom d'offre (D-21, D-35). */
const meResponse = z.object({
  user: z.object({ id: z.uuid(), email: z.string(), displayName: z.string() }),
  tenant: z.object({ id: z.uuid(), name: z.string(), kind: z.enum(TENANT_KINDS) }),
  entitlements: entitlementsSchema,
});

/** Membres et groupes proposés pour une même recherche. */
const DIRECTORY_PAGE = 20;
/** Recherches de membres par utilisateur et par minute : une par frappe, au plus. */
const DIRECTORY_PER_MINUTE = 120;

const DISPLAY_NAME_MAX = 200;

/** Nom affiché tiré du jeton : espaces retirés, e-mail à défaut, tronqué sans couper un caractère. */
function displayNameFrom(name: string | null, email: string): string {
  const base = (name ?? '').trim() || email;
  if (base.length <= DISPLAY_NAME_MAX) return base;
  let cut = base.slice(0, DISPLAY_NAME_MAX);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}

/**
 * Le compte et le tenant de la requête authentifiée : compte créé à la première requête (D-35),
 * refus explicite (403) si le tenant n'est pas provisionné ou si le compte est désactivé. Toute route
 * qui agit pour un utilisateur passe par ici.
 */
export async function resolveAccount(
  request: FastifyRequest,
  deps: { identity: Pick<IdentityApi, 'ensureUser'>; tenancy: Pick<TenancyApi, 'getTenant'> },
): Promise<{ user: User; tenant: Tenant }> {
  const auth = requireAuth(request);
  // Le tenant vient du jeton (D-30) ; un tenant inconnu ne crée jamais de compte.
  const tenant = await deps.tenancy.getTenant(auth.tenantId);
  if (tenant === null) {
    throw new ProblemError({
      status: 403,
      slug: 'tenant-not-provisioned',
      title: 'Organisation non provisionnée',
    });
  }
  let user;
  try {
    user = await deps.identity.ensureUser(auth.tenantId, {
      keycloakSub: auth.subject,
      email: auth.email,
      displayName: displayNameFrom(auth.name, auth.email),
    });
  } catch (error) {
    if (error instanceof MemberLimitReachedError) {
      throw new ProblemError({
        status: 403,
        slug: 'member-limit-reached',
        title: 'Nombre maximal de membres atteint',
      });
    }
    if (error instanceof ZodError) {
      // Profil Keycloak inutilisable (e-mail trop long…) : refus explicite plutôt qu'une 500.
      throw new ProblemError({
        status: 403,
        slug: 'invalid-profile',
        title: 'Profil du compte incomplet ou invalide',
      });
    }
    if (error instanceof DuplicateUserError) {
      // Sans dire où : le compte peut appartenir à un autre tenant.
      throw new ProblemError({
        status: 409,
        slug: 'account-conflict',
        title: 'Compte en conflit avec un compte existant',
      });
    }
    throw error;
  }
  if (user.status === 'disabled') {
    throw new ProblemError({ status: 403, slug: 'account-disabled', title: 'Compte désactivé' });
  }
  return { user, tenant };
}

export function registerIdentityRoutes(
  app: AnyFastifyInstance,
  deps: { identity: IdentityApi; tenancy: Pick<TenancyApi, 'getTenant' | 'getEntitlements'> },
): void {
  const { identity, tenancy } = deps;

  app.withTypeProvider<ZodTypeProvider>().get(
    '/me',
    {
      schema: {
        tags: ['identity'],
        operationId: 'getMe',
        summary: 'Compte, tenant et droits d’usage de l’utilisateur connecté',
        response: { 200: meResponse },
      },
    },
    async (request) => {
      const auth = requireAuth(request);
      const { user, tenant } = await resolveAccount(request, { identity, tenancy });
      const entitlements = await tenancy.getEntitlements(auth.tenantId);
      return {
        user: { id: user.userId, email: user.email, displayName: user.displayName },
        tenant: { id: tenant.tenantId, name: tenant.name, kind: tenant.kind },
        entitlements,
      };
    },
  );

  app.withTypeProvider<ZodTypeProvider>().get(
    '/members',
    {
      preHandler: userRateLimit(app, { name: 'members', perMinute: DIRECTORY_PER_MINUTE }),
      schema: {
        tags: ['identity'],
        operationId: 'searchMembers',
        summary: 'Membres et groupes de son espace, par nom ou adresse, sans soi-même',
        querystring: z
          .object({
            q: z
              .string()
              .max(100)
              .regex(/^[^\p{Cs}\0]*$/u)
              .default(''),
            type: z.enum(['user', 'group']).optional(),
          })
          .strict(),
        response: {
          200: z.object({
            items: z.array(
              z.object({
                type: z.enum(['user', 'group']),
                id: z.uuid(),
                name: z.string(),
                email: z.string().nullable(),
              }),
            ),
          }),
        },
      },
    },
    async (request) => {
      const { tenantId } = requireAuth(request);
      const { user } = await resolveAccount(request, { identity, tenancy });
      const found = await identity.searchDirectory(tenantId, {
        ...request.query,
        limit: DIRECTORY_PAGE + 1,
      });
      return { items: found.filter((m) => m.id !== user.userId).slice(0, DIRECTORY_PAGE) };
    },
  );
}
