// Commandes d'administration de l'image core : `docker compose run --rm core admin <commande>`.
// Configuration lue dans l'environnement (newgate-admin.env) ; aucun message ne cite une valeur
// de variable, un secret ou un nom de fichier. Codes : 0 réussite, 1 erreur, 2 écarts trouvés.
import { parseArgs } from 'node:util';
import { createS3BlobStorage, loadDriveStorageConfig } from '@newgate/module-drive';
import { createTokenIssuer, loadMailConfig } from '@newgate/module-mail';
import { createTenancyModule, PLAN_IDS, type PlanId } from '@newgate/module-tenancy';
import { ConfigError, createModuleDatabase, loadConfig } from '@newgate/platform';
import pg from 'pg';
import { z } from 'zod';
import { CORE_MIGRATIONS } from '../modules.ts';
import { bootstrapInstance } from './bootstrap.ts';
import { AdminError } from './errors.ts';
import { createKeycloakAdmin } from './keycloak.ts';
import { migrateInstance } from './migrate.ts';
import { verifyStorage } from './storage.ts';
import { ensureOrganizationTenant } from './tenant.ts';

export interface AdminIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const consoleIo: AdminIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

export const USAGE = `usage : admin <commande>
  bootstrap        base newgate, rôles newgate_owner et newgate_backup, bases keycloak et stalwart
  migrate          provisionne et migre chaque module
  create-bucket    crée le bucket S3 des contenus
  create-tenant    --org <alias> --name <nom> --plan <${PLAN_IDS.join('|')}>
  verify-storage   [--tenant <uuid>] ; code 2 si un contenu manque ou diffère
  check-stalwart   Stalwart accepte un jeton dérivé (D-69) ; lancé dans le conteneur core`;

/**
 * Compte de sonde de check-stalwart : fixe, jamais celui d'un utilisateur (identifiants Keycloak
 * aléatoires). Stalwart le crée au premier jeton ; personne d'autre ne peut en signer.
 */
const PROBE_ACCOUNT = '00000000-0000-0000-0000-000000000000';

const pgUrl = z.string().regex(/^postgres(ql)?:\/\/[^/]+\/[^/]+$/);
const secret = z.string().min(16);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Erreur d'usage (options) : code 1 avec l'usage. */
class UsageError extends Error {}

function options(
  args: readonly string[],
  names: readonly string[],
): Record<string, string | undefined> {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: Object.fromEntries(names.map((n) => [n, { type: 'string' as const }])),
      strict: true,
      allowPositionals: false,
    });
    return values;
  } catch {
    throw new UsageError(`options attendues : ${names.map((n) => `--${n}`).join(', ')}`);
  }
}

const commands: Record<
  string,
  (args: readonly string[], env: Record<string, string | undefined>, io: AdminIo) => Promise<number>
> = {
  async bootstrap(args, env, io) {
    options(args, []);
    const c = loadConfig(
      z.object({
        NEWGATE_PG_SUPERUSER_URL: pgUrl,
        NEWGATE_PG_OWNER_URL: pgUrl,
        NEWGATE_PG_BACKUP_URL: pgUrl,
        NEWGATE_PG_KEYCLOAK_PASSWORD: secret,
        NEWGATE_PG_STALWART_PASSWORD: secret,
      }),
      env,
    );
    await bootstrapInstance({
      superuserUrl: c.NEWGATE_PG_SUPERUSER_URL,
      ownerUrl: c.NEWGATE_PG_OWNER_URL,
      backupUrl: c.NEWGATE_PG_BACKUP_URL,
      keycloakPassword: c.NEWGATE_PG_KEYCLOAK_PASSWORD,
      stalwartPassword: c.NEWGATE_PG_STALWART_PASSWORD,
    });
    io.out('✓ base prête (newgate_owner, newgate_backup, keycloak, stalwart)');
    return 0;
  },

  async migrate(args, env, io) {
    options(args, []);
    const keys = CORE_MIGRATIONS.flatMap(({ module }) => [
      `NEWGATE_PG_PASSWORD_${module.toUpperCase()}`,
      `NEWGATE_PG_RELAY_PASSWORD_${module.toUpperCase()}`,
    ]);
    const c = loadConfig(
      z.object({
        NEWGATE_PG_OWNER_URL: pgUrl,
        ...Object.fromEntries(keys.map((k) => [k, secret])),
      }),
      env,
    ) as Record<string, string>;
    const done = await migrateInstance({
      ownerUrl: c.NEWGATE_PG_OWNER_URL ?? '',
      passwords: (module) => ({
        password: c[`NEWGATE_PG_PASSWORD_${module.toUpperCase()}`] ?? '',
        relayPassword: c[`NEWGATE_PG_RELAY_PASSWORD_${module.toUpperCase()}`] ?? '',
      }),
    });
    for (const { module, applied } of done) {
      io.out(
        `✓ ${module} : ${applied.length === 0 ? 'à jour' : `migrations ${applied.join(', ')}`}`,
      );
    }
    return 0;
  },

  async 'check-stalwart'(args, env, io) {
    options(args, []);
    const mail = loadMailConfig(env);
    const token = await createTokenIssuer({
      issuerUrl: mail.issuerUrl,
      accountDomain: mail.accountDomain,
      privateKey: mail.privateKey,
    }).sign(`${PROBE_ACCOUNT}@${mail.accountDomain}`, ['calendars']);
    const response = await fetch(new URL('/jmap/session', mail.jmapUrl), {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    if (response.status !== 200 || !body.includes('urn:ietf:params:jmap:calendars')) {
      io.err(`Stalwart refuse le jeton dérivé (HTTP ${String(response.status)})`);
      return 1;
    }
    io.out('✓ Stalwart accepte un jeton dérivé (D-69)');
    return 0;
  },

  async 'create-bucket'(args, env, io) {
    options(args, []);
    const storage = createS3BlobStorage(loadDriveStorageConfig(env));
    try {
      await storage.ensureBucket();
    } finally {
      storage.close();
    }
    io.out('✓ bucket S3 prêt');
    return 0;
  },

  async 'create-tenant'(args, env, io) {
    const o = options(args, ['org', 'name', 'plan']);
    if (o.org === undefined || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(o.org)) {
      throw new UsageError('--org <alias> attendu (minuscules, chiffres, tirets)');
    }
    if (o.name === undefined || o.name.trim() === '') throw new UsageError('--name <nom> attendu');
    if (o.plan === undefined || !(PLAN_IDS as readonly string[]).includes(o.plan)) {
      throw new UsageError(`--plan attendu parmi ${PLAN_IDS.join(', ')}`);
    }
    const c = loadConfig(
      z.object({
        NEWGATE_DATABASE_URL_TENANCY: pgUrl,
        NEWGATE_KEYCLOAK_URL: z.url({ protocol: /^https?$/ }),
        NEWGATE_KEYCLOAK_REALM: z
          .string()
          .regex(/^[a-z0-9-]+$/)
          .default('newgate'),
        NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID: z.string().min(1).default('newgate-admin'),
        NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: secret,
      }),
      env,
    );
    const db = createModuleDatabase({
      module: 'tenancy',
      connectionString: c.NEWGATE_DATABASE_URL_TENANCY,
    });
    try {
      const result = await ensureOrganizationTenant(
        {
          tenancy: createTenancyModule({ db }),
          keycloak: createKeycloakAdmin({
            baseUrl: c.NEWGATE_KEYCLOAK_URL,
            realm: c.NEWGATE_KEYCLOAK_REALM,
            clientId: c.NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID,
            clientSecret: c.NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET,
          }),
        },
        { org: o.org, name: o.name.trim(), planId: o.plan as PlanId },
      );
      io.out(
        `✓ ${o.org} : tenant ${result.tenantId} (${result.created ? 'créé' : 'existant'}), ${String(result.members)} membre(s)`,
      );
      return 0;
    } finally {
      await db.close();
    }
  },

  async 'verify-storage'(args, env, io) {
    const o = options(args, ['tenant']);
    if (o.tenant !== undefined && !UUID.test(o.tenant)) {
      throw new UsageError('--tenant <uuid> attendu');
    }
    const c = loadConfig(z.object({ NEWGATE_PG_BACKUP_URL: pgUrl }), env);
    const storage = createS3BlobStorage(loadDriveStorageConfig(env));
    const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
    try {
      const { checked, issues } = await verifyStorage(
        { backup, storage },
        o.tenant === undefined ? {} : { tenantId: o.tenant },
      );
      for (const issue of issues) io.out(JSON.stringify(issue));
      io.err(`${String(checked)} contenu(s) vérifié(s), ${String(issues.length)} écart(s)`);
      return issues.length === 0 ? 0 : 2;
    } finally {
      storage.close();
      await backup.end();
    }
  },
};

export async function runAdmin(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  io: AdminIo = consoleIo,
): Promise<number> {
  const [name, ...rest] = args;
  const command = name === undefined ? undefined : commands[name];
  if (command === undefined) {
    if (name !== undefined) io.err('commande inconnue');
    io.err(USAGE);
    return 1;
  }
  try {
    return await command(rest, env, io);
  } catch (error) {
    if (error instanceof ConfigError) {
      for (const issue of error.issues) io.err(`variable ${issue.key} : ${issue.message}`);
      return 1;
    }
    if (error instanceof UsageError) {
      io.err(error.message);
      io.err(USAGE);
      return 1;
    }
    if (error instanceof AdminError) {
      io.err(`échec : ${error.message}`);
      return 1;
    }
    // Erreur imprévue (Postgres, S3…) : son type et son code seulement, jamais son message.
    const e = error as { name?: unknown; code?: unknown };
    const kind = typeof e.name === 'string' ? e.name : 'erreur';
    const code = typeof e.code === 'string' ? ` (${e.code})` : '';
    io.err(`échec de ${name ?? ''} : ${kind}${code}`);
    return 1;
  }
}
