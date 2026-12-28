// admin drive rescan-shared : nouvelle analyse régulière de ce qui est partagé (D-122, D-125). Un fichier infecté dont
// la signature n'est connue que plus tard serait sinon ouvert par d'autres sans jamais être revu. Lancé chaque nuit
// par la minuterie de `scan-host.sh`. Les contenus restent utilisables en attendant leur verdict.
import { createDriveScanAdmin } from '@newgate/module-drive';
import { createModuleDatabase, loadConfig, parseTenantId } from '@newgate/platform';
import pg from 'pg';
import { z } from 'zod';
import { SCAN_WAIT_MINUTES } from './drive-health.ts';

/** Âge d'un verdict à partir duquel un contenu partagé est revu. */
export const SHARED_SCAN_DAYS = 7;
/** Un lot finit bien avant le délai qui déclenche l'alerte de santé, même sur une petite machine. */
const BATCH_COUNT = 20;
const BATCH_BYTES = 256 * 2 ** 20;
const POLL_MS = 2000;
/** Attente d'un lot : sous le délai d'alerte. */
const BATCH_WAIT_MS = (SCAN_WAIT_MINUTES - 1) * 60_000;
const MAX_MINUTES = 120;

const pgUrl = z.string().regex(/^postgres(ql)?:\/\/[^/]+\/[^/]+$/);

interface Shared {
  tenant: string;
  blob: string;
  bytes: number;
}

/** Contenus sains, courants ou d'une version, de tout ce qui est sous un élément partagé, au verdict trop vieux. */
async function dueContents(backup: pg.Pool): Promise<Shared[]> {
  const { rows } = await backup.query<{ tenant: string; blob: string; bytes: string }>(
    `with recursive shared(tenant_id, node_id) as (
       select tenant_id, object_id from authz.relations
        where object_type = 'drive_node' and relation in ('viewer', 'commenter', 'editor')
       union
       select n.tenant_id, n.node_id from drive.nodes n
         join shared s on n.tenant_id = s.tenant_id and n.parent_id = s.node_id
     ), cited as (
       select n.tenant_id, n.blob_id from drive.nodes n join shared using (tenant_id, node_id)
        where n.blob_id is not null
       union
       select v.tenant_id, v.blob_id from drive.versions v join shared using (tenant_id, node_id)
     )
     select tenant_id::text as tenant, blob_id::text as blob, b.size_bytes::text as bytes
       from drive.blobs b join cited using (tenant_id, blob_id)
      where b.scan_status = 'clean' and b.scanned_seq = b.scan_seq
        and b.scanned_at < now() - make_interval(days => $1)
      order by b.scanned_at, b.blob_id`,
    [SHARED_SCAN_DAYS],
  );
  return rows.map(({ bytes, ...row }) => ({ ...row, bytes: Number(bytes) }));
}

function nextBatch(due: readonly Shared[]): Shared[] {
  const batch: Shared[] = [];
  let bytes = 0;
  for (const content of due.slice(0, BATCH_COUNT)) {
    bytes += content.bytes;
    if (batch.length > 0 && bytes > BATCH_BYTES) break;
    batch.push(content);
  }
  return batch;
}

/** Où en est un lot : ce qui attend son verdict, ce qui n'est plus sain. Un contenu effacé n'attend plus rien. */
async function progress(
  backup: pg.Pool,
  batch: readonly Shared[],
): Promise<{ waiting: number; blocked: number }> {
  const { rows } = await backup.query<{ waiting: number; blocked: number }>(
    `select count(*) filter (where scanned_seq < scan_seq)::int as waiting,
            count(*) filter (where scanned_seq = scan_seq and scan_status <> 'clean')::int as blocked
       from drive.blobs
      where (tenant_id, blob_id) in (select * from unnest($1::uuid[], $2::uuid[]))`,
    [batch.map((c) => c.tenant), batch.map((c) => c.blob)],
  );
  return rows[0] ?? { waiting: 0, blocked: 0 };
}

export interface SharedRescan {
  /** Analysés de nouveau. */
  done: number;
  /** Parmi eux, ceux qui ne sont plus sains : plus personne ne les ouvre. */
  blocked: number;
  /** Pas encore demandés : la prochaine fois, les plus anciens d'abord. */
  left: number;
  /** Demandés, sans verdict à temps. */
  stuck: number;
}

/**
 * Remet en file un petit lot à la fois, et attend ses verdicts : la file ne grossit pas, les dépôts passent devant.
 * Un contenu illisible ne prive pas les autres de leur analyse ; deux lots de suite sans aucun verdict, si.
 */
export async function rescanShared(deps: {
  backup: pg.Pool;
  rescan: (tenant: string, blobId: string) => Promise<number>;
  sleep: (ms: number) => Promise<void>;
  now?: () => number;
  maxMinutes?: number;
}): Promise<SharedRescan> {
  const { backup, now = Date.now } = deps;
  const end = now() + (deps.maxMinutes ?? MAX_MINUTES) * 60_000;
  let due = await dueContents(backup);
  const total = { done: 0, stuck: 0, blocked: 0 };
  let silent = 0;
  while (due.length > 0 && silent < 2 && now() < end) {
    const batch = nextBatch(due);
    due = due.slice(batch.length);
    for (const { tenant, blob } of batch) await deps.rescan(tenant, blob);
    const limit = now() + BATCH_WAIT_MS;
    let state = { waiting: batch.length, blocked: 0 };
    while (state.waiting > 0 && now() < limit) {
      await deps.sleep(POLL_MS);
      state = await progress(backup, batch);
    }
    total.done += batch.length - state.waiting;
    total.stuck += state.waiting;
    total.blocked += state.blocked;
    silent = state.waiting === batch.length ? silent + 1 : 0;
  }
  return { ...total, left: due.length };
}

export async function driveRescanShared(
  env: Record<string, string | undefined>,
  io: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  const c = loadConfig(
    z.object({ NEWGATE_DATABASE_URL_DRIVE: pgUrl, NEWGATE_PG_BACKUP_URL: pgUrl }),
    env,
  );
  const db = createModuleDatabase({
    module: 'drive',
    connectionString: c.NEWGATE_DATABASE_URL_DRIVE,
  });
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  try {
    const admin = createDriveScanAdmin({ db });
    const { done, left, stuck, blocked } = await rescanShared({
      backup,
      rescan: (tenant, blobId) => admin.rescan(parseTenantId(tenant), { blobId }),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    if (stuck > 0) {
      io.err(
        `${String(stuck)} contenu(s) partagé(s) sans verdict à temps : antivirus arrêté ou occupé, ou contenu illisible (admin events failed list)`,
      );
    }
    io.out(
      `${stuck > 0 ? '✗' : '✓'} ${String(done)} contenu(s) partagé(s) analysé(s) de nouveau, dont ${String(blocked)} bloqué(s) ; ${String(left)} pour la prochaine fois`,
    );
    return stuck > 0 ? 1 : 0;
  } finally {
    await Promise.all([db.close(), backup.end()]);
  }
}
