// admin create-tenant : tenant d'une organisation Keycloak, dont l'identifiant est écrit dans
// l'attribut newgate_tenant_id de chaque membre (D-30). Idempotent, même logique que db:seed.
import type { PlanId, TenancyApi } from '@newgate/module-tenancy';
import { DatabaseQueryError, parseTenantId } from '@newgate/platform';
import { AdminError } from './errors.ts';
import type { KeycloakAdmin } from './keycloak.ts';

export const ATTRIBUTE = 'newgate_tenant_id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function ensureOrganizationTenant(
  deps: { tenancy: Pick<TenancyApi, 'createTenant' | 'getTenant'>; keycloak: KeycloakAdmin },
  input: { org: string; name: string; planId: PlanId },
): Promise<{ tenantId: string; created: boolean; members: number }> {
  const org = await deps.keycloak.findOrganization(input.org);
  if (org === null) throw new AdminError(`organisation Keycloak ${input.org} introuvable`);
  const users = await deps.keycloak.members(org.id);
  if (users.length === 0) throw new AdminError(`organisation ${input.org} sans membre`);

  // Un tenant déjà écrit sur un membre n'est repris que s'il existe et appartient à cette organisation.
  let tenantId: string | undefined;
  for (const value of users.map((u) => u.attributes?.[ATTRIBUTE]?.[0])) {
    if (value === undefined || !UUID.test(value)) continue;
    const tenant = await deps.tenancy.getTenant(parseTenantId(value));
    if (tenant?.keycloakOrgId === org.id) {
      tenantId = tenant.tenantId;
      break;
    }
  }
  let created = false;
  if (tenantId === undefined) {
    const tenant = await deps.tenancy
      .createTenant({
        kind: 'organization',
        name: input.name,
        planId: input.planId,
        keycloakOrgId: org.id,
      })
      .catch((error: unknown) => {
        // Le tenant existe mais aucun membre ne le désigne : la RLS empêche de le retrouver ici.
        if (error instanceof DatabaseQueryError && error.sqlState === '23505') {
          throw new AdminError(
            `un tenant existe déjà pour ${input.org} mais aucun membre ne le désigne`,
          );
        }
        throw error;
      });
    tenantId = tenant.tenantId;
    created = true;
  }
  for (const user of users) {
    if (user.attributes?.[ATTRIBUTE]?.[0] === tenantId) continue;
    await deps.keycloak.updateUser({
      ...user,
      attributes: { ...user.attributes, [ATTRIBUTE]: [tenantId] },
    });
  }
  return { tenantId, created, members: users.length };
}
