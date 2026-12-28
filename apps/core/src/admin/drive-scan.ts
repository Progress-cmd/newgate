// admin drive release | rescan : libération d'un contenu infecté ou inanalysable, nouvelle analyse (D-90, D-93).
// Connexion avec le rôle du module (NEWGATE_DATABASE_URL_DRIVE). Aucune ligne ne cite un nom de fichier : tenant,
// contenu et raison (liste fermée) seulement.
import { parseArgs } from 'node:util';
import {
  createDriveScanAdmin,
  RELEASE_REASONS,
  type ReleaseReason,
  type RescanTarget,
} from '@newgate/module-drive';
import {
  createModuleDatabase,
  loadConfig,
  type ModuleDatabase,
  parseTenantId,
  runDataMigration,
  type TenantId,
} from '@newgate/platform';
import pg from 'pg';
import { z } from 'zod';
import { driveScanStatus, driveUsage } from './drive-health.ts';
import { driveRescanShared } from './drive-shared.ts';
import { AdminError, UsageError } from './errors.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATUSES = ['pending', 'clean', 'infected', 'unscannable'] as const;
const pgUrl = z.string().regex(/^postgres(ql)?:\/\/[^/]+\/[^/]+$/);

export const DRIVE_USAGE = `drive scan-backfill ; publie l'analyse des contenus existants, tenant par tenant (D-93)
  drive scan-status [--check] ; nombres par statut, identifiants des infected et unscannable ; --check : code 1 si une analyse attend plus de 10 min
  drive rescan-shared ; analyse de nouveau ce qui est partagé et n'a pas été vu depuis 7 jours, chaque nuit (D-125)
  drive usage [--days <n>] ; aperçus et téléchargements par jour, tous tenants, 28 jours par défaut
  drive release --tenant <uuid> --blob <uuid> --reason <${RELEASE_REASONS.join('|')}> --confirm
  drive rescan --tenant <uuid> (--blob <uuid> | --status <${STATUSES.join('|')}>) ; tout nouveau verdict efface la libération : à refaire après un rescan`;

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

function parse(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        tenant: { type: 'string' },
        blob: { type: 'string' },
        reason: { type: 'string' },
        status: { type: 'string' },
        confirm: { type: 'boolean' },
        check: { type: 'boolean' },
        days: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch {
    throw new UsageError(
      'options attendues : --tenant, --blob, --reason, --status, --confirm, --check, --days',
    );
  }
}

function usageDays(value = '28'): number {
  const days = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (days < 1 || days > 366) throw new UsageError('--days attendu entre 1 et 366');
  return days;
}

const releaseMessages = {
  'not-found': 'contenu introuvable dans ce tenant',
  'not-releasable':
    'ce contenu n’a rien à libérer (seuls un infected et un unscannable hors too_large)',
  changed: 'le verdict a changé pendant la libération : relire le statut puis recommencer',
} as const;

/** Nom de la migration de données du rattrapage (D-93), dans `newgate_admin.data_migrations`. */
const BACKFILL_NAME = 'scan-backfill';
/** Relecture des contenus déclarés sains avant la seconde lecture (D-122) : une étape à part, notée de même. */
const SECOND_READ_NAME = 'second-read';
/** Relecture des contenus refusés avant D-126, notée de même. */
const OLD_DOCUMENTS_NAME = 'old-documents';
/** Relecture des contenus sans type, pour l'aperçu des textes (D-127), notée de même. */
const TEXTS_NAME = 'text-preview';
const STEP_NAMES = {
  backfill: BACKFILL_NAME,
  secondRead: SECOND_READ_NAME,
  oldDocuments: OLD_DOCUMENTS_NAME,
  texts: TEXTS_NAME,
} as const;

/**
 * Rattrapage de l'analyse (D-93), tenant par tenant, noté dans `newgate_admin.data_migrations` : un tenant fait est
 * sauté, un tenant interrompu reprend sans republier ce qui est déjà en file.
 */
export function backfillDriveScan(deps: {
  db: ModuleDatabase;
  owner: pg.Pool;
  tenants: readonly TenantId[];
  name?: string;
  step?: keyof typeof STEP_NAMES;
  afterBatch?: (queued: number, tenantId: TenantId) => void;
}): Promise<{ done: number; skipped: number }> {
  const admin = createDriveScanAdmin({ db: deps.db });
  const step = deps.step ?? 'backfill';
  return runDataMigration(deps.owner, {
    module: 'drive',
    name: deps.name ?? STEP_NAMES[step],
    tenants: deps.tenants,
    perTenant: async (tenantId) => {
      await admin[step](tenantId, {
        afterBatch: (queued) => deps.afterBatch?.(queued, tenantId),
      });
    },
  });
}

async function scanBackfill(env: Record<string, string | undefined>, io: Io): Promise<number> {
  const c = loadConfig(
    z.object({
      NEWGATE_DATABASE_URL_DRIVE: pgUrl,
      NEWGATE_PG_OWNER_URL: pgUrl,
      NEWGATE_PG_BACKUP_URL: pgUrl,
    }),
    env,
  );
  const db = createModuleDatabase({
    module: 'drive',
    connectionString: c.NEWGATE_DATABASE_URL_DRIVE,
  });
  const owner = new pg.Pool({ connectionString: c.NEWGATE_PG_OWNER_URL, max: 1 });
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  try {
    // La RLS cache les autres tenants au module : leur liste vient du rôle de sauvegarde.
    const { rows } = await backup.query<{ id: string }>(
      'select tenant_id::text as id from tenancy.tenants order by tenant_id',
    );
    const tenants = rows.map(({ id }) => parseTenantId(id));
    const result = await backfillDriveScan({
      db,
      owner,
      tenants,
      afterBatch: (queued, tenant) => {
        io.out(JSON.stringify({ event: 'drive.scan-backfill', tenant, queued }));
      },
    });
    for (const [step, event] of [
      ['secondRead', 'drive.second-read'],
      ['oldDocuments', 'drive.old-documents'],
      ['texts', 'drive.text-preview'],
    ] as const) {
      await backfillDriveScan({
        db,
        owner,
        tenants,
        step,
        afterBatch: (queued, tenant) => {
          io.out(JSON.stringify({ event, tenant, queued }));
        },
      });
    }
    // Jamais noté comme fait (D-125) : une version d'avant, remise un temps, analyse sans dire les macros. Une fois
    // tout relu, il ne trouve plus rien.
    const admin = createDriveScanAdmin({ db });
    for (const tenant of tenants) {
      await admin.macros(tenant, {
        afterBatch: (queued) => {
          io.out(JSON.stringify({ event: 'drive.macros', tenant, queued }));
        },
      });
    }
    io.out(
      `✓ rattrapage : ${String(result.done)} tenant(s) traité(s), ${String(result.skipped)} déjà fait(s)`,
    );
    return 0;
  } finally {
    await Promise.all([db.close(), owner.end(), backup.end()]);
  }
}

export async function runDriveScan(
  [action, ...args]: readonly string[],
  env: Record<string, string | undefined>,
  io: Io,
): Promise<number> {
  if (
    action !== 'release' &&
    action !== 'rescan' &&
    action !== 'scan-backfill' &&
    action !== 'scan-status' &&
    action !== 'rescan-shared' &&
    action !== 'usage'
  ) {
    throw new UsageError(
      'drive scan-backfill|scan-status|usage|release|rescan|rescan-shared attendu',
    );
  }
  const o = parse(args);
  if (
    action === 'scan-backfill' ||
    action === 'scan-status' ||
    action === 'usage' ||
    action === 'rescan-shared'
  ) {
    const allowed: readonly string[] = {
      'scan-status': ['check'],
      usage: ['days'],
      'scan-backfill': [],
      'rescan-shared': [],
    }[action];
    const unexpected = Object.keys(o).filter((name) => !allowed.includes(name));
    if (unexpected.length > 0) throw new UsageError(`options inattendues pour drive ${action}`);
    if (action === 'usage') return driveUsage(env, io, usageDays(o.days));
    if (action === 'rescan-shared') return driveRescanShared(env, io);
    return action === 'scan-backfill'
      ? scanBackfill(env, io)
      : driveScanStatus(env, io, o.check === true);
  }
  if (o.check !== undefined) throw new UsageError('--check n’existe que pour scan-status');
  if (o.days !== undefined) throw new UsageError('--days n’existe que pour usage');
  if (o.tenant === undefined || !UUID.test(o.tenant))
    throw new UsageError('--tenant <uuid> attendu');
  const tenant = parseTenantId(o.tenant);
  if (o.blob !== undefined && !UUID.test(o.blob)) throw new UsageError('--blob <uuid> attendu');

  let target: RescanTarget | undefined;
  let reason: ReleaseReason | undefined;
  if (action === 'release') {
    if (o.blob === undefined) throw new UsageError('--blob <uuid> attendu');
    reason = RELEASE_REASONS.find((r) => r === o.reason);
    if (reason === undefined) {
      throw new UsageError(`--reason attendu parmi ${RELEASE_REASONS.join(', ')}`);
    }
    if (o.confirm !== true)
      throw new UsageError('--confirm exigé : une libération est journalisée');
    if (o.status !== undefined) throw new UsageError('--status n’existe pas pour release');
  } else {
    if ((o.blob === undefined) === (o.status === undefined)) {
      throw new UsageError('--blob <uuid> ou --status <statut> attendu, pas les deux');
    }
    const status = STATUSES.find((s) => s === o.status);
    if (o.status !== undefined && status === undefined) {
      throw new UsageError(`--status attendu parmi ${STATUSES.join(', ')}`);
    }
    target =
      o.blob !== undefined ? { blobId: o.blob } : status === undefined ? undefined : { status };
    if (o.reason !== undefined || o.confirm === true) {
      throw new UsageError('--reason et --confirm n’existent pas pour rescan');
    }
  }

  const c = loadConfig(z.object({ NEWGATE_DATABASE_URL_DRIVE: pgUrl }), env);
  const db = createModuleDatabase({
    module: 'drive',
    connectionString: c.NEWGATE_DATABASE_URL_DRIVE,
  });
  try {
    const admin = createDriveScanAdmin({ db });
    if (action === 'release' && o.blob !== undefined && reason !== undefined) {
      const result = await admin.release(tenant, o.blob);
      if (result !== 'released' && result !== 'already-released') {
        throw new AdminError(releaseMessages[result]);
      }
      if (result === 'released') {
        io.out(JSON.stringify({ event: 'drive.release', tenant, blob: o.blob, reason }));
      }
      io.out(result === 'released' ? '✓ contenu libéré' : '✓ contenu déjà libéré');
      return 0;
    }
    if (target === undefined) throw new UsageError('--blob <uuid> ou --status <statut> attendu');
    const count = await admin.rescan(tenant, target);
    if (count === 0 && 'blobId' in target)
      throw new AdminError('contenu introuvable dans ce tenant');
    io.out(`✓ ${String(count)} contenu(s) remis en file d'analyse, statut inchangé`);
    return 0;
  } finally {
    await db.close();
  }
}
