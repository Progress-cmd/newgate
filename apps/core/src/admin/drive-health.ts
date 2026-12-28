// admin drive scan-status | drive usage | health (D-91, D-93) : état de l'analyse, usage et santé de l'instance. Lu avec le rôle de
// sauvegarde (lecture seule, tous tenants), comme verify-storage. Aucune sortie ne cite un nom de fichier, un
// contenu ou un message d'erreur : des identifiants, des nombres et des raisons de liste fermée seulement.
import { createOutboxRelay, loadConfig } from '@newgate/platform';
import pg from 'pg';
import { z } from 'zod';
import { relayUrlsOf } from './events.ts';

/** Au-delà de ce délai, une analyse demandée qui n'a pas de verdict est un problème (D-91). */
export const SCAN_WAIT_MINUTES = 10;
/** Lignes `infected` et `unscannable` listées au plus. */
const LISTED_LIMIT = 1000;
const STATUSES = ['pending', 'clean', 'infected', 'unscannable'] as const;
const pgUrl = z.string().regex(/^postgres(ql)?:\/\/[^/]+\/[^/]+$/);

interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
}

/**
 * Analyses demandées qui attendent leur verdict depuis plus de 10 min : un contenu `pending`, ou dont une nouvelle
 * génération (`scan_seq`) n'a pas encore son verdict. Depuis `scan_queued_at`, ou `created_at` pour un contenu jamais
 * mis en file (chemin oublié, ou contenu d'avant la migration que le rattrapage n'a pas repris).
 */
export async function waitingScans(backup: pg.Pool): Promise<number> {
  const { rows } = await backup.query<{ n: number }>(
    `select count(*)::int as n from drive.blobs
      where (scanned_seq is null or scanned_seq < scan_seq)
        and coalesce(scan_queued_at, created_at) < now() - make_interval(mins => $1)`,
    [SCAN_WAIT_MINUTES],
  );
  return rows[0]?.n ?? 0;
}

const waitingLine = (n: number): string =>
  `${String(n)} contenu(s) attendent leur analyse depuis plus de ${String(SCAN_WAIT_MINUTES)} min`;

/** `drive scan-status [--check]` : code 1 avec `--check` si une analyse attend trop longtemps. */
export async function driveScanStatus(
  env: Record<string, string | undefined>,
  io: Io,
  check: boolean,
): Promise<number> {
  const c = loadConfig(z.object({ NEWGATE_PG_BACKUP_URL: pgUrl }), env);
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  try {
    const counts = await backup.query<{ status: string; n: number }>(
      'select scan_status as status, count(*)::int as n from drive.blobs group by scan_status',
    );
    for (const status of STATUSES) {
      const count = counts.rows.find((r) => r.status === status)?.n ?? 0;
      io.out(JSON.stringify({ status, count }));
    }
    const blocked = await backup.query<{
      tenant: string;
      blob: string;
      status: string;
      reason: string | null;
    }>(
      `select tenant_id::text as tenant, blob_id::text as blob, scan_status as status, scan_reason as reason
         from drive.blobs where scan_status in ('infected', 'unscannable')
         order by tenant_id, blob_id limit ${String(LISTED_LIMIT + 1)}`,
    );
    for (const row of blocked.rows.slice(0, LISTED_LIMIT)) {
      io.out(JSON.stringify({ event: 'drive.scan-status', ...row }));
    }
    if (blocked.rows.length > LISTED_LIMIT)
      io.err(`liste tronquée à ${String(LISTED_LIMIT)} contenus`);
    if (!check) return 0;
    const waiting = await waitingScans(backup);
    if (waiting > 0) io.err(waitingLine(waiting));
    return waiting > 0 ? 1 : 0;
  } finally {
    await backup.end();
  }
}

/**
 * `drive usage` : aperçus et téléchargements émis par jour UTC, tous tenants (indicateur de la visionneuse, D-56). Les
 * téléchargements ne sont pas comptés par format : la part de la visionneuse est donc un minimum.
 */
export async function driveUsage(
  env: Record<string, string | undefined>,
  io: Io,
  days: number,
): Promise<number> {
  const c = loadConfig(z.object({ NEWGATE_PG_BACKUP_URL: pgUrl }), env);
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  try {
    const { rows } = await backup.query<{
      day: string;
      previewsImage: number;
      previewsPdf: number;
      previewsText: number;
      downloads: number;
    }>(
      `select day::text, sum(previews_image)::int as "previewsImage", sum(previews_pdf)::int as "previewsPdf",
              sum(previews_text)::int as "previewsText",
              sum(downloads)::int as downloads
         from drive.daily_stats where day > (now() at time zone 'utc')::date - $1::int
        group by day order by day`,
      [days],
    );
    let [images, pdfs, texts, downloads, viewerDays] = [0, 0, 0, 0, 0];
    for (const row of rows) {
      io.out(JSON.stringify(row));
      images += row.previewsImage;
      pdfs += row.previewsPdf;
      texts += row.previewsText;
      downloads += row.downloads;
      if (row.previewsImage + row.previewsPdf + row.previewsText > 0) viewerDays += 1;
    }
    const previews = images + pdfs + texts;
    const total = previews + downloads;
    io.out(
      total === 0
        ? `${String(days)} jours : aucune consultation`
        : `${String(days)} jours : ${String(previews)} aperçus (${String(images)} images, ${String(pdfs)} PDF, ${String(texts)} textes) ` +
            `sur ${String(viewerDays)} jours, ${String(downloads)} téléchargements tous formats ; ` +
            `visionneuse : au moins ${String(Math.floor((100 * previews) / total))} % des consultations`,
    );
    return 0;
  } finally {
    await backup.end();
  }
}

/**
 * `admin health` : une ligne par problème, code 1 s'il y en a. Événements dans la file des échecs de chaque module
 * dont le relais est configuré (D-91), et analyses qui attendent trop. Une configuration manquante est une erreur
 * (code 1 par `runAdmin`), jamais un « tout va bien ».
 */
export async function adminHealth(
  env: Record<string, string | undefined>,
  io: Io,
): Promise<number> {
  const c = loadConfig(z.object({ NEWGATE_PG_BACKUP_URL: pgUrl }), env);
  const urls = relayUrlsOf(undefined, env);
  const backup = new pg.Pool({ connectionString: c.NEWGATE_PG_BACKUP_URL, max: 1 });
  let problems = 0;
  try {
    for (const [module, connectionString] of Object.entries(urls)) {
      const relay = createOutboxRelay({ module, connectionString });
      try {
        const failed = await relay.countFailed();
        if (failed > 0) {
          problems += 1;
          io.err(`${module} : ${String(failed)} événement(s) dans la file des échecs`);
        }
      } finally {
        await relay.close();
      }
    }
    const waiting = await waitingScans(backup);
    if (waiting > 0) {
      problems += 1;
      io.err(waitingLine(waiting));
    }
    if (problems === 0) io.out('✓ rien à signaler');
    return problems === 0 ? 0 : 1;
  } finally {
    await backup.end();
  }
}
