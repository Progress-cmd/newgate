// Commandes d'administration de l'image core : `docker compose run --rm core admin <commande>`.
// Configuration lue dans l'environnement (newgate-admin.env) ; aucun message ne cite une valeur
// de variable, un secret ou un nom de fichier. Codes : 0 réussite, 1 erreur, 2 écarts trouvés.
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import {
  createOfficeRevocation,
  createS3BlobStorage,
  loadDriveStorageConfig,
  RevocationIncompleteError,
} from '@newgate/module-drive';
import { createIdentityModule } from '@newgate/module-identity';
import {
  createAddressDirectory,
  createCalendarCollections,
  createJmapClient,
  createMailModule,
  createTokenIssuer,
  listCreatedAddresses,
  loadMailConfig,
  mailAccountStatus,
  NotFoundError,
  reserveManagedAddresses,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import { createTenancyModule, mailboxBytes, PLAN_IDS, type PlanId } from '@newgate/module-tenancy';
import {
  ConfigError,
  createModuleDatabase,
  loadConfig,
  parseTenantId,
  type TenantId,
} from '@newgate/platform';
import pg from 'pg';
import { z } from 'zod';
import { CORE_MIGRATIONS } from '../modules.ts';
import {
  type AccountDeps,
  type AccountResult,
  disableAccount,
  enableAccount,
  syncAccounts,
} from './account.ts';
import { bootstrapInstance } from './bootstrap.ts';
import { AdminError, UsageError } from './errors.ts';
import { DRIVE_USAGE, runDriveScan } from './drive-scan.ts';
import { adminHealth } from './drive-health.ts';
import { runEventsFailed } from './events.ts';
import { createKeycloakAdmin, type KeycloakAccounts } from './keycloak.ts';
import {
  aliasPlan,
  listCreatedMailAddresses,
  parseMailAddressesInput,
  resolveMailUsers,
} from './mail-addresses.ts';
import { type DomainZone, mailDns } from './mail-dns.ts';
import { mailSpace, parseMailLimits } from './mail-space.ts';
import { migrateInstance } from './migrate.ts';
import { verifyStorage } from './storage.ts';
import { ensureOrganizationTenant } from './tenant.ts';

export interface AdminIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Entrée standard entière (mail-addresses, mail-dns). */
  stdin?: () => Promise<string>;
}

const consoleIo: AdminIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  stdin: () => text(process.stdin),
};

export const USAGE = `usage : admin <commande>
  bootstrap        base newgate, rôles newgate_owner et newgate_backup, bases keycloak et stalwart
  migrate          provisionne et migre chaque module
  create-bucket    crée le bucket S3 des contenus
  create-tenant    --org <alias> --name <nom> --plan <${PLAN_IDS.join('|')}>
  verify-storage   [--tenant <uuid>] ; code 2 si un contenu manque ou diffère
  office revoke    [--tenant <uuid>] ; supprime les jetons et verrous d'édition (incident, D-86). Arrêter l'éditeur avant
  ${DRIVE_USAGE}
  check-stalwart   Stalwart accepte un jeton dérivé (D-69) ; lancé dans le conteneur core
  events failed    list [--module <m>] [--limit <n>] | retry <id…>|--all --module <m> | discard <id…> --confirm ; file des échecs de l'outbox (D-91)
  health           problèmes à signaler (file des échecs, analyses en attente) ; une ligne chacun, code 1 s'il y en a (D-91)
  mail-addresses   lit mail-addresses.json sur l'entrée standard, écrit le plan des alias et des plafonds (D-74, D-78)
  mail-dns         lit mail-addresses.json puis les zones de Stalwart, écrit les enregistrements DNS
  mail-space       [--alert-gb <n>] ; place de chaque boîte (D-119) ; avec un seuil, compte seulement celles au-dessus, code 2 ; dans le conteneur core
  mailbox-limits   écrit la limite de chaque boîte, tirée des droits d'usage (D-120) ; --stdin la pose dans Stalwart, dans le conteneur core
  account-disable  --user <nom de connexion> ; désactive dans Keycloak et NewGate (D-119). Lancé par account.sh, qui coupe aussi le mail
  account-enable   --user <nom de connexion> ; rétablit dans NewGate et Keycloak. Lancé par account.sh
  account-sync     coupe un compte désactivé ou supprimé dans Keycloak seul, nomme les coupures à finir. Lancé par account.sh sync
  mail-suspend     --stdin (une ligne « tenant utilisateur » par compte), ou --tenant <uuid> --user <uuid> [--if-exists] ; coupe l'envoi et les clients (D-78) ; dans le conteneur core
  mail-resume      --tenant <uuid> --user <uuid> [--if-exists] ; rétablit le compte ; dans le conteneur core`;

/**
 * Compte de sonde de check-stalwart : fixe, jamais celui d'un utilisateur (identifiants Keycloak
 * aléatoires). Stalwart le crée au premier jeton ; personne d'autre ne peut en signer.
 */
const PROBE_ACCOUNT = '00000000-0000-0000-0000-000000000000';

const pgUrl = z.string().regex(/^postgres(ql)?:\/\/[^/]+\/[^/]+$/);
const secret = z.string().min(16);
const zoneSchema = z.object({ name: z.string(), dnsZoneFile: z.string() });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const keycloakEnv = {
  NEWGATE_KEYCLOAK_URL: z.url({ protocol: /^https?$/ }),
  NEWGATE_KEYCLOAK_REALM: z
    .string()
    .regex(/^[a-z0-9-]+$/)
    .default('newgate'),
  NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID: z.string().min(1).default('newgate-admin'),
  NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: secret,
};

function keycloakOf(c: {
  NEWGATE_KEYCLOAK_URL: string;
  NEWGATE_KEYCLOAK_REALM: string;
  NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID: string;
  NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET: string;
}) {
  return createKeycloakAdmin({
    baseUrl: c.NEWGATE_KEYCLOAK_URL,
    realm: c.NEWGATE_KEYCLOAK_REALM,
    clientId: c.NEWGATE_KEYCLOAK_ADMIN_CLIENT_ID,
    clientSecret: c.NEWGATE_KEYCLOAK_ADMIN_CLIENT_SECRET,
  });
}

/** Lignes JSON de l'entrée standard ; l'erreur ne cite pas leur contenu. */
async function stdinJson(io: AdminIo): Promise<unknown[]> {
  const input = (await io.stdin?.()) ?? '';
  try {
    return input
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line) as unknown);
  } catch {
    throw new AdminError('entrée standard illisible : une valeur JSON par ligne attendue');
  }
}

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

/** Tous les tenants, lus par le rôle de sauvegarde : la RLS les cache aux modules. */
async function listTenants(backup: pg.Pool): Promise<TenantId[]> {
  const { rows } = await backup.query<{ id: string }>(
    'select tenant_id::text as id from tenancy.tenants order by tenant_id',
  );
  return rows.map(({ id }) => parseTenantId(id));
}

/** Keycloak, identity et le rôle de sauvegarde (la RLS cache les autres tenants aux modules). */
async function withAccounts<T>(
  env: Record<string, string | undefined>,
  run: (deps: AccountDeps & { backup: pg.Pool; keycloak: KeycloakAccounts }) => Promise<T>,
): Promise<T> {
  const c = loadConfig(
    z.object({
      NEWGATE_DATABASE_URL_TENANCY: pgUrl,
      NEWGATE_DATABASE_URL_IDENTITY: pgUrl,
      NEWGATE_PG_BACKUP_URL: pgUrl,
      ...keycloakEnv,
    }),
    env,
  );
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  const tenancyDb = createModuleDatabase({
    module: 'tenancy',
    connectionString: c.NEWGATE_DATABASE_URL_TENANCY,
  });
  const identityDb = createModuleDatabase({
    module: 'identity',
    connectionString: c.NEWGATE_DATABASE_URL_IDENTITY,
  });
  try {
    return await run({
      backup,
      keycloak: keycloakOf(c),
      identity: createIdentityModule({
        db: identityDb,
        tenancy: createTenancyModule({ db: tenancyDb }),
      }),
      tenantOf: async (sub) => {
        const { rows } = await backup.query<{ id: string }>(
          'select tenant_id::text as id from identity.users where keycloak_sub = $1',
          [sub],
        );
        return rows[0] === undefined ? null : parseTenantId(rows[0].id);
      },
    });
  } finally {
    await Promise.all([tenancyDb.close(), identityDb.close(), backup.end()]);
  }
}

/** account-disable et account-enable : la sortie standard ne porte que « tenant utilisateur », lue par account.sh. */
async function changeAccount(
  change: typeof disableAccount,
  args: readonly string[],
  env: Record<string, string | undefined>,
  io: AdminIo,
): Promise<AccountResult> {
  const { user: username } = options(args, ['user']);
  if (username === undefined || username.trim() === '') {
    throw new UsageError('--user <nom de connexion> attendu');
  }
  const result = await withAccounts(env, (deps) => change(deps, username));
  if (result.user !== null) {
    io.out(`${result.user.tenantId} ${result.user.userId}`);
  } else if (result.failures.length === 0) {
    io.err('aucun compte NewGate pour cette personne : rien à changer hors de Keycloak');
  }
  return result;
}

/**
 * mail-suspend et mail-resume : lancés dans core, seul à pouvoir signer un jeton dérivé (D-69). Rend null
 * pour un compte inconnu avec `--if-exists`.
 */
async function changeMailAccount(
  action: 'suspendAccount' | 'resumeAccount',
  args: readonly string[],
  env: Record<string, string | undefined>,
): Promise<string | null> {
  const ifExists = args.includes('--if-exists');
  const { tenant, user } = options(
    args.filter((arg) => arg !== '--if-exists'),
    ['tenant', 'user'],
  );
  if (tenant === undefined || user === undefined || !UUID.test(tenant) || !UUID.test(user)) {
    throw new UsageError('--tenant <uuid> --user <uuid> attendus');
  }
  const config = loadMailConfig(env);
  const { NEWGATE_DATABASE_URL_MAIL } = loadConfig(
    z.object({ NEWGATE_DATABASE_URL_MAIL: pgUrl }),
    env,
  );
  const db = createModuleDatabase({ module: 'mail', connectionString: NEWGATE_DATABASE_URL_MAIL });
  try {
    const mail = createMailModule({
      db,
      tokens: createTokenIssuer({
        issuerUrl: config.issuerUrl,
        accountDomain: config.accountDomain,
        privateKey: config.privateKey,
      }),
      jmap: createJmapClient({ baseUrl: config.jmapUrl }),
      calendars: createCalendarCollections({ baseUrl: config.jmapUrl }),
      accountDomain: config.accountDomain,
      davUrl: config.davUrl,
      // Couper et rétablir n'ouvrent aucune boîte.
      mailboxBytes: () => Promise.reject(new Error('inattendu')),
    });
    await mail[action]({ tenantId: parseTenantId(tenant), userId: user });
    return user;
  } catch (error) {
    if (error instanceof NotFoundError && ifExists) return null;
    if (error instanceof NotFoundError) throw new AdminError('compte inconnu dans ce tenant');
    throw error;
  } finally {
    await db.close();
  }
}

/** Comptes de Stalwart ; dans le conteneur core, seul à pouvoir signer un jeton dérivé (D-69). */
function directoryOf(env: Record<string, string | undefined>) {
  const config = loadMailConfig(env);
  return createAddressDirectory({
    jmap: createJmapClient({ baseUrl: config.jmapUrl }),
    tokens: createTokenIssuer({
      issuerUrl: config.issuerUrl,
      accountDomain: config.accountDomain,
      privateKey: config.privateKey,
    }),
  });
}

/** `core` peut occuper les places simultanées du compte de service : une requête refusée se retente. */
async function retried<T>(task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (!(error instanceof StalwartUnavailableError) || attempt === 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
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
    // Rôle d'analyse (D-89) : facultatif tant que la mise en service ne génère pas ces secrets (tâche 12).
    const scanKeys = CORE_MIGRATIONS.map(
      ({ module }) => `NEWGATE_PG_WORKER_PASSWORD_${module.toUpperCase()}`,
    );
    const c = loadConfig(
      z.object({
        NEWGATE_PG_OWNER_URL: pgUrl,
        ...Object.fromEntries(keys.map((k) => [k, secret])),
        ...Object.fromEntries(scanKeys.map((k) => [k, secret.optional()])),
      }),
      env,
    ) as Record<string, string | undefined>;
    const done = await migrateInstance({
      ownerUrl: c.NEWGATE_PG_OWNER_URL ?? '',
      passwords: (module) => {
        const scanPassword = c[`NEWGATE_PG_WORKER_PASSWORD_${module.toUpperCase()}`];
        return {
          password: c[`NEWGATE_PG_PASSWORD_${module.toUpperCase()}`] ?? '',
          relayPassword: c[`NEWGATE_PG_RELAY_PASSWORD_${module.toUpperCase()}`] ?? '',
          ...(scanPassword === undefined ? {} : { scanPassword }),
        };
      },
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
        ...keycloakEnv,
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
          keycloak: keycloakOf(c),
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

  async events(args, env, io) {
    return runEventsFailed(args, env, io);
  },

  async 'account-disable'(args, env, io) {
    const { failures } = await changeAccount(disableAccount, args, env, io);
    for (const failure of failures) io.err(failure);
    if (failures.length === 0) return 0;
    io.err('coupure incomplète : relancer la commande');
    return 1;
  },

  async 'account-enable'(args, env, io) {
    await changeAccount(enableAccount, args, env, io);
    return 0;
  },

  async 'account-sync'(args, env, io) {
    options(args, []);
    const { marked, toCut, failures } = await withAccounts(
      env,
      async ({ backup, keycloak, identity }) => {
        const accounts = await backup.query<{ t: string; u: string; sub: string; status: string }>(
          'select tenant_id::text as t, user_id::text as u, keycloak_sub as sub, status from identity.users',
        );
        const mail = await backup.query<{ t: string; u: string; pending: boolean }>(
          // « À finir » ne vaut que pour un compte coupé : une version d'avant la colonne la laisse en rétablissant.
          `select tenant_id::text as t, user_id::text as u, status = 'disabled' as pending
           from mail.accounts where status = 'active' or cut_pending`,
        );
        return syncAccounts({
          keycloak,
          identity,
          accounts: accounts.rows.map(({ t, u, sub, status }) => ({
            tenantId: parseTenantId(t),
            userId: u,
            sub,
            status: status === 'disabled' ? 'disabled' : 'active',
          })),
          openMail: mail.rows.map(({ t, u, pending }) => ({
            tenantId: parseTenantId(t),
            userId: u,
            cutPending: pending,
          })),
        });
      },
    );
    for (const { tenantId, userId } of toCut) io.out(`${tenantId} ${userId}`);
    for (const userId of marked) io.err(`${userId} : désactivé dans Keycloak, coupé dans NewGate`);
    for (const failure of failures) io.err(failure);
    return failures.length === 0 ? 0 : 1;
  },

  async 'mail-suspend'(args, env, io) {
    if (args.length === 1 && args[0] === '--stdin') {
      const lines = ((await io.stdin?.()) ?? '').split('\n').filter((line) => line !== '');
      let code = 0;
      for (const line of lines) {
        const [tenant = '', user = '', ...rest] = line.split(' ');
        // Chaque compte compte : l'échec de l'un n'empêche pas les suivants.
        try {
          if (rest.length > 0) throw new UsageError('« tenant utilisateur » attendu');
          const ids = ['--tenant', tenant, '--user', user, '--if-exists'];
          await changeMailAccount('suspendAccount', ids, env);
          io.out(`✓ ${user} : mail, agenda et contacts coupés`);
        } catch (error) {
          if (error instanceof ConfigError) throw error;
          code = 1;
          io.err(
            UUID.test(user)
              ? `${user} : mail non coupé`
              : '« tenant utilisateur » attendu par ligne',
          );
        }
      }
      return code;
    }
    const user = await changeMailAccount('suspendAccount', args, env);
    io.out(
      user === null
        ? '✓ aucun compte mail à suspendre'
        : `✓ ${user} : suspendu, mots de passe d'application détruits`,
    );
    return 0;
  },

  async 'mail-resume'(args, env, io) {
    const user = await changeMailAccount('resumeAccount', args, env);
    io.out(
      user === null
        ? '✓ aucun compte mail à rétablir'
        : `✓ ${user} : rétabli ; s'il y a eu un déploiement depuis, relancer deploy.sh`,
    );
    return 0;
  },

  async 'mail-space'(args, env, io) {
    const { 'alert-gb': alertGb } = options(args, ['alert-gb']);
    const directory = directoryOf(env);
    return mailSpace(await retried(() => directory.spaces()), alertGb, io);
  },

  // En deux temps, comme mail-suspend : admin lit tous les tenants, core seul signe pour Stalwart.
  async 'mailbox-limits'(args, env, io) {
    if (args.length === 1 && args[0] === '--stdin') {
      const wanted = parseMailLimits((await io.stdin?.()) ?? '');
      const directory = directoryOf(env);
      const current = await retried(() => directory.spaces());
      let changed = 0;
      let over = 0;
      for (const { userId, usedBytes, limitBytes } of current) {
        // Zéro s'écrit 1 : pour Stalwart, il voudrait dire « sans limite ».
        const limit = Math.max(1, wanted.get(userId) ?? limitBytes ?? 1);
        if (!wanted.has(userId)) continue;
        if (usedBytes >= limit) over += 1;
        if (limit === limitBytes) continue;
        await retried(() => directory.space(userId, limit));
        changed += 1;
      }
      const s = changed > 1 ? 's' : '';
      io.out(`${String(changed)} limite${s} de boîte mise${s} à jour`);
      // Des nombres seulement : la sortie du déploiement ne nomme personne.
      if (over > 0) {
        io.err(
          `${String(over)} boîte${over > 1 ? 's' : ''} déjà au-dessus de sa limite, donc pleine${over > 1 ? 's' : ''} : admin mail-space`,
        );
      }
      const known = new Set(current.map(({ userId }) => userId));
      const strangers = current.filter(({ userId }) => !wanted.has(userId)).length;
      const lost = [...wanted.keys()].filter((userId) => !known.has(userId)).length;
      if (strangers > 0) {
        io.err(
          `${String(strangers)} compte(s) de Stalwart absent(s) de la base : limite inchangée`,
        );
      }
      if (lost > 0) io.err(`${String(lost)} compte(s) de la base absent(s) de Stalwart`);
      return 0;
    }
    options(args, []);
    const c = loadConfig(
      z.object({ NEWGATE_DATABASE_URL_TENANCY: pgUrl, NEWGATE_PG_BACKUP_URL: pgUrl }),
      env,
    );
    const db = createModuleDatabase({
      module: 'tenancy',
      connectionString: c.NEWGATE_DATABASE_URL_TENANCY,
    });
    const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
    try {
      const tenancy = createTenancyModule({ db });
      const { rows } = await backup.query<{ t: string; u: string[] }>(
        `select tenant_id::text as t, array_agg(user_id::text) as u from mail.accounts
         where stalwart_account_id is not null group by tenant_id`,
      );
      for (const { t, u } of rows) {
        const bytes = mailboxBytes(await tenancy.getEntitlements(parseTenantId(t)));
        for (const userId of u) io.out(`${userId} ${String(bytes)}`);
      }
      return 0;
    } finally {
      await Promise.all([db.close(), backup.end()]);
    }
  },

  async 'mail-addresses'(args, env, io) {
    options(args, []);
    const c = loadConfig(
      z.object({
        NEWGATE_DATABASE_URL_TENANCY: pgUrl,
        NEWGATE_DATABASE_URL_IDENTITY: pgUrl,
        NEWGATE_DATABASE_URL_MAIL: pgUrl,
        NEWGATE_PG_BACKUP_URL: pgUrl,
        ...keycloakEnv,
      }),
      env,
    );
    const [first] = await stdinJson(io);
    const input = parseMailAddressesInput(first);
    const tenancyDb = createModuleDatabase({
      module: 'tenancy',
      connectionString: c.NEWGATE_DATABASE_URL_TENANCY,
    });
    const identityDb = createModuleDatabase({
      module: 'identity',
      connectionString: c.NEWGATE_DATABASE_URL_IDENTITY,
    });
    const mailDb = createModuleDatabase({
      module: 'mail',
      connectionString: c.NEWGATE_DATABASE_URL_MAIL,
    });
    const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
    try {
      const tenancy = createTenancyModule({ db: tenancyDb });
      const identity = createIdentityModule({ db: identityDb, tenancy });
      const users = await resolveMailUsers(Object.keys(input.addresses), {
        keycloak: keycloakOf(c),
        identity: {
          getUserBySub: async (tenantId, sub) => {
            const user = await identity.getUserBySub(parseTenantId(tenantId), sub);
            return user === null ? null : { id: user.userId };
          },
        },
        tenancy: {
          getEntitlements: (tenantId) => tenancy.getEntitlements(parseTenantId(tenantId)),
        },
        mailAccountStatus: (tenantId, userId) =>
          mailAccountStatus(mailDb, { tenantId: parseTenantId(tenantId), userId }),
      });
      const created = await listCreatedMailAddresses({
        listTenants: () => listTenants(backup),
        tenancy: {
          getEntitlements: (tenantId) => tenancy.getEntitlements(parseTenantId(tenantId)),
        },
        listCreatedAddresses: (tenantId) => listCreatedAddresses(mailDb, parseTenantId(tenantId)),
      });
      const { ndjson, missing, skipped } = aliasPlan(input, users, created);
      const holders = Object.entries(input.addresses).flatMap(([username, addresses]) => {
        const user = users.get(username);
        if (user?.tenantId === undefined) return [];
        const { userId } = user;
        const tenantId = parseTenantId(user.tenantId);
        return addresses.map((address) => ({ tenantId, userId, address: address.toLowerCase() }));
      });
      await reserveManagedAddresses(mailDb, await listTenants(backup), holders);
      io.out(ndjson.trimEnd());
      for (const username of missing) {
        io.err(
          `${username} : pas encore de compte mail ; ses adresses seront posées au déploiement qui suit sa première connexion`,
        );
      }
      for (const address of skipped) {
        io.err(
          `${address} : créée dans l'appli sur un domaine que l'instance n'a plus ; pas posée`,
        );
      }
      return 0;
    } finally {
      await Promise.all([tenancyDb.close(), identityDb.close(), mailDb.close(), backup.end()]);
    }
  },

  async 'mail-dns'(args, _env, io) {
    options(args, []);
    const [first, ...zones] = await stdinJson(io);
    const input = parseMailAddressesInput(first);
    const { text: records, pending } = mailDns(
      input,
      zones.map((zone): DomainZone => {
        const parsed = zoneSchema.safeParse(zone);
        if (!parsed.success) throw new AdminError('zone de Stalwart illisible');
        return parsed.data;
      }),
    );
    io.out(records);
    for (const domain of pending) {
      io.err(`${domain} : clés DKIM pas encore créées par Stalwart ; relancer deploy.sh`);
    }
    return 0;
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

  async health(args, env, io) {
    options(args, []);
    return adminHealth(env, io);
  },

  async drive(args, env, io) {
    return runDriveScan(args, env, io);
  },

  async office([action, ...args], env, io) {
    if (action !== 'revoke') throw new UsageError('office revoke attendu');
    const { tenant } = options(args, ['tenant']);
    if (tenant !== undefined && !UUID.test(tenant)) throw new UsageError('--tenant <uuid> attendu');
    const c = loadConfig(
      z.object({ NEWGATE_DATABASE_URL_DRIVE: pgUrl, NEWGATE_PG_BACKUP_URL: pgUrl }),
      env,
    );
    const db = createModuleDatabase({
      module: 'drive',
      connectionString: c.NEWGATE_DATABASE_URL_DRIVE,
    });
    const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
    const summary = (r: { tokens: number; locks: number }) =>
      `${String(r.tokens)} jeton(s) et ${String(r.locks)} verrou(s) d'édition supprimés`;
    try {
      const revocation = createOfficeRevocation({
        db,
        // La RLS cache les autres tenants au module : leur liste vient du rôle de sauvegarde.
        listTenants: () => listTenants(backup),
      });
      io.out(
        `✓ ${summary(await revocation.revokeAll(tenant === undefined ? undefined : parseTenantId(tenant)))}`,
      );
      return 0;
    } catch (error) {
      if (!(error instanceof RevocationIncompleteError)) throw error;
      io.err(`révocation incomplète : ${summary(error.revoked)}`);
      for (const id of error.remaining) io.err(`tenant ${id} : sessions peut-être encore ouvertes`);
      io.err('relancer la commande');
      return 1;
    } finally {
      await Promise.all([db.close(), backup.end()]);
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
