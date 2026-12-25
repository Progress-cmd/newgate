// pnpm db:seed : tenants de démonstration (idempotent). Pour chaque organisation Keycloak de la pile de dev,
// crée le tenant s'il n'existe pas et écrit son identifiant dans l'attribut newgate_tenant_id des membres (D-30).
import { mkdirSync, writeFileSync } from 'node:fs';
import { createS3BlobStorage } from '@newgate/module-drive';
import { createTenancyModule, type PlanId } from '@newgate/module-tenancy';
import { createModuleDatabase, DatabaseQueryError, parseTenantId } from '@newgate/platform';
import { dev, LOCAL_DIR, MAIL_OPEN_TO_FILE, modulePasswords, postgresUrl } from './dev-env.ts';
import { closeDevAgent } from './http.ts';
import { keycloakAdmin } from './keycloak-admin.ts';

const DEV_TENANTS: readonly { org: string; name: string; planId: PlanId }[] = [
  { org: 'acme', name: 'Acme', planId: 'business' },
  { org: 'globex', name: 'Globex', planId: 'pro' },
];
/**
 * Deuxième personne d'Acme, pour essayer le partage. Créée ici et non dans le realm : une pile déjà en place la reçoit
 * sans repartir de zéro.
 */
const COLLEAGUE = {
  org: 'acme',
  username: 'carol@acme.test',
  firstName: 'Carol',
  lastName: 'Acme',
  password: 'dev-carol-password',
};
/** Ses membres peuvent créer des adresses et des redirections (D-105), lu par dev-env.ts. */
const MAIL_OPEN_ORG = 'acme';
const ATTRIBUTE = 'newgate_tenant_id';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface UserRep {
  id: string;
  attributes?: Record<string, string[]>;
  [key: string]: unknown;
}

const db = createModuleDatabase({
  module: 'tenancy',
  connectionString: postgresUrl('ng_tenancy', modulePasswords('tenancy').password),
});
const tenancy = createTenancyModule({ db });
const storage = createS3BlobStorage({
  endpoint: dev.s3.endpoint,
  region: 'us-east-1',
  bucket: dev.s3.bucket,
  accessKeyId: dev.s3.accessKey,
  secretAccessKey: dev.s3.secretKey,
});

async function ensureColleague(orgId: string): Promise<void> {
  const { username, firstName, lastName, password } = COLLEAGUE;
  const find = () =>
    keycloakAdmin<{ id: string }[]>(
      `/newgate/users?exact=true&username=${encodeURIComponent(username)}`,
    );
  if ((await find()).length === 0) {
    await keycloakAdmin('/newgate/users', {
      method: 'POST',
      body: {
        username,
        email: username,
        emailVerified: true,
        firstName,
        lastName,
        enabled: true,
        credentials: [{ type: 'password', value: password, temporary: false }],
      },
    });
  }
  const [user] = await find();
  if (user === undefined) throw new Error(`utilisateur ${username} absent`);
  const members = await keycloakAdmin<{ id: string }[]>(`/newgate/organizations/${orgId}/members`);
  if (members.some((m) => m.id === user.id)) return;
  await keycloakAdmin(`/newgate/organizations/${orgId}/members`, { method: 'POST', body: user.id });
}

try {
  // Bucket des contenus du drive (D-23), créé s'il manque.
  await storage.ensureBucket();
  console.log(`✓ bucket S3 ${dev.s3.bucket}`);
  for (const t of DEV_TENANTS) {
    // La recherche `exact` de Keycloak porte sur le nom, pas sur l'alias : on filtre ici.
    const orgs = await keycloakAdmin<{ id: string; alias: string }[]>(
      '/newgate/organizations?max=1000',
    );
    const org = orgs.find((o) => o.alias === t.org);
    if (org === undefined) throw new Error(`organisation Keycloak ${t.org} absente`);
    if (t.org === COLLEAGUE.org) await ensureColleague(org.id);
    const members = await keycloakAdmin<{ id: string }[]>(
      `/newgate/organizations/${org.id}/members`,
    );
    const users = await Promise.all(
      members.map((m) => keycloakAdmin<UserRep>(`/newgate/users/${m.id}`)),
    );
    if (users.length === 0) throw new Error(`organisation ${t.org} sans membre`);

    // Un tenant déjà écrit sur un membre n'est réutilisé que s'il existe et appartient à cette organisation.
    let tenantId: string | undefined;
    for (const value of users.map((u) => u.attributes?.[ATTRIBUTE]?.[0])) {
      if (value === undefined || !UUID.test(value)) continue;
      const tenant = await tenancy.getTenant(parseTenantId(value));
      if (tenant?.keycloakOrgId === org.id) {
        tenantId = tenant.tenantId;
        break;
      }
    }
    let created = false;
    if (tenantId === undefined) {
      const tenant = await tenancy
        .createTenant({
          kind: 'organization',
          name: t.name,
          planId: t.planId,
          keycloakOrgId: org.id,
        })
        .catch((error: unknown) => {
          // Le tenant de l'organisation existe, mais aucun membre ne le désigne : la RLS empêche
          // de le retrouver par organisation. Repartir d'un realm neuf.
          if (error instanceof DatabaseQueryError && error.sqlState === '23505') {
            throw new Error(
              `un tenant existe déjà pour ${t.org} mais aucun membre ne le désigne : lancer pnpm dev:realm:reset`,
            );
          }
          throw error;
        });
      tenantId = tenant.tenantId;
      created = true;
    }

    for (const user of users) {
      if (user.attributes?.[ATTRIBUTE]?.[0] === tenantId) continue;
      // Représentation complète renvoyée telle quelle : un PUT partiel pourrait effacer d'autres champs.
      await keycloakAdmin(`/newgate/users/${user.id}`, {
        method: 'PUT',
        body: { ...user, attributes: { ...user.attributes, [ATTRIBUTE]: [tenantId] } },
      });
    }
    if (t.org === MAIL_OPEN_ORG) {
      mkdirSync(LOCAL_DIR, { recursive: true });
      writeFileSync(MAIL_OPEN_TO_FILE, `${tenantId}\n`);
    }
    console.log(
      `✓ ${t.org} : tenant ${tenantId} (${created ? 'créé' : 'existant'}), ${String(users.length)} membre(s)`,
    );
  }
} finally {
  storage.close();
  await db.close();
  await closeDevAgent();
}
