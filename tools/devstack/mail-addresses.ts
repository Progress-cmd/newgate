// pnpm dev:mail:addresses : pose les adresses lisibles de la pile de dev (D-74), comme deploy.sh en
// production, et leurs plafonds d'envoi (D-78). Un utilisateur doit s'être connecté et avoir ouvert l'agenda une fois (compte mail créé).
import {
  aliasPlan,
  listCreatedMailAddresses,
  resolveMailUsers,
} from '@newgate/core/admin/mail-addresses';
import { createIdentityModule } from '@newgate/module-identity';
import { listCreatedAddresses, mailAccountStatus } from '@newgate/module-mail';
import { createTenancyModule } from '@newgate/module-tenancy';
import { createModuleDatabase, parseTenantId } from '@newgate/platform';
import pg from 'pg';
import { dev, devAppEnv, modulePasswords, postgresUrl } from './dev-env.ts';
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

const tenancyDb = open('tenancy');
const identityDb = open('identity');
const mailDb = open('mail');
const backup = new pg.Pool({
  connectionString: postgresUrl('newgate_backup', dev.postgres.backupPassword),
  max: 1,
});
try {
  const tenancy = createTenancyModule({ db: tenancyDb });
  const identity = createIdentityModule({ db: identityDb, tenancy });
  const addresses: Record<string, string[]> = Object.fromEntries(
    Object.entries(DEV_MAIL.addresses).map(([username, list]) => [username, [...list]]),
  );
  const users = await resolveMailUsers(Object.keys(addresses), {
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
    tenancy: { getEntitlements: (tenantId) => tenancy.getEntitlements(parseTenantId(tenantId)) },
    mailAccountStatus: (tenantId, userId) =>
      mailAccountStatus(mailDb, { tenantId: parseTenantId(tenantId), userId }),
  });
  const created = await listCreatedMailAddresses({
    listTenants: async () => {
      const { rows } = await backup.query<{ id: string }>(
        'select tenant_id::text as id from tenancy.tenants order by tenant_id',
      );
      return rows.map(({ id }) => id);
    },
    tenancy: { getEntitlements: (tenantId) => tenancy.getEntitlements(parseTenantId(tenantId)) },
    listCreatedAddresses: (tenantId) => listCreatedAddresses(mailDb, parseTenantId(tenantId)),
  });
  const { ndjson, missing } = aliasPlan(
    {
      technicalDomain: DEV_STALWART.technicalDomain,
      domains: [DEV_MAIL.domain],
      addresses,
      serviceMail: devAppEnv().NEWGATE_MAIL_OPEN_TO !== '',
    },
    users,
    created,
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
  await Promise.all([tenancyDb.close(), identityDb.close(), mailDb.close(), backup.end()]);
  await closeDevAgent();
}
