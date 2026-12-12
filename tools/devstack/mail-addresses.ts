// pnpm dev:mail:addresses : pose les adresses lisibles de la pile de dev (D-74), comme deploy.sh en
// production. Un utilisateur doit s'être connecté et avoir ouvert l'agenda une fois (compte mail créé).
import { aliasPlan, resolveMailUsers } from '@newgate/core/admin/mail-addresses';
import { createIdentityModule } from '@newgate/module-identity';
import { isAccountProvisioned } from '@newgate/module-mail';
import { createModuleDatabase, parseTenantId } from '@newgate/platform';
import { modulePasswords, postgresUrl } from './dev-env.ts';
import { closeDevAgent } from './http.ts';
import { keycloakAdmin } from './keycloak-admin.ts';
import { applyPlanAndStart, DEV_MAIL, DEV_STALWART } from './stalwart.ts';

const open = (module: string) =>
  createModuleDatabase({
    module,
    connectionString: postgresUrl(`ng_${module}`, modulePasswords(module).password),
  });

interface UserRep {
  id: string;
  username: string;
  attributes?: Record<string, string[]>;
}

const identityDb = open('identity');
const mailDb = open('mail');
try {
  const identity = createIdentityModule({
    db: identityDb,
    tenancy: { getEntitlements: () => Promise.reject(new Error('lecture seule')) },
  });
  const addresses: Record<string, string[]> = Object.fromEntries(
    Object.entries(DEV_MAIL.addresses).map(([username, list]) => [username, [...list]]),
  );
  const userIds = await resolveMailUsers(Object.keys(addresses), {
    keycloak: {
      findUserByUsername: async (username) => {
        const query = new URLSearchParams({ username, exact: 'true' });
        const users = await keycloakAdmin<UserRep[]>(`/newgate/users?${query.toString()}`);
        return users.find((u) => u.username === username) ?? null;
      },
    },
    identity: {
      getUserBySub: async (tenantId, sub) => {
        const user = await identity.getUserBySub(parseTenantId(tenantId), sub);
        return user === null ? null : { id: user.userId };
      },
    },
    hasMailAccount: (tenantId, userId) =>
      isAccountProvisioned(mailDb, { tenantId: parseTenantId(tenantId), userId }),
  });
  const { ndjson, missing } = aliasPlan(
    { technicalDomain: DEV_STALWART.technicalDomain, domains: [DEV_MAIL.domain], addresses },
    userIds,
  );
  await applyPlanAndStart(ndjson);
  for (const [username, list] of Object.entries(addresses)) {
    console.log(
      missing.includes(username)
        ? `- ${username} : pas encore de compte mail (se connecter et ouvrir l'agenda), puis relancer`
        : `✓ ${username} : ${list.join(', ')}`,
    );
  }
} finally {
  await Promise.all([identityDb.close(), mailDb.close()]);
  await closeDevAgent();
}
