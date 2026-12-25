// Requêtes des sessions de téléversement, des contenus et du quota (D-42, D-45). Toujours dans une
// transaction withTenant.
import type { TenantDb, TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import type { BlobOrigin } from '../domain/scan.ts';
import { announceStored } from './scans.ts';

export interface UploadRow {
  uploadId: string;
  userId: string;
  parentId: string;
  name: string;
  nameKey: string;
  sizeBytes: number;
  blobId: string;
  status: 'pending' | 'receiving';
  expiresAt: Date;
}

type RawUpload = Omit<UploadRow, 'sizeBytes' | 'expiresAt'> & {
  sizeBytes: string | number;
  expiresAt: string | Date;
};

const COLUMNS = sql.raw(`upload_id as "uploadId", user_id as "userId", parent_id as "parentId",
  name, name_key as "nameKey", size_bytes as "sizeBytes", blob_id as "blobId", status,
  expires_at as "expiresAt"`);

const toUpload = (r: RawUpload): UploadRow => ({
  ...r,
  sizeBytes: Number(r.sizeBytes),
  expiresAt: r.expiresAt instanceof Date ? r.expiresAt : new Date(r.expiresAt),
});

/** Session sans premier octet : 1 h ; transfert en cours : 24 h (docs/securite/drive.md, D3). */
const PENDING_TTL = sql.raw(`interval '1 hour'`);
const RECEIVING_TTL = sql.raw(`interval '24 hours'`);
/** Enregistrement de l'éditeur, 100 Mio au plus sur le réseau interne : 2 h (D-87). */
const EDIT_TTL = sql.raw(`interval '2 hours'`);

export async function ensureUsage(tx: TenantDb, tenantId: TenantId): Promise<void> {
  await tx.execute(
    sql`insert into drive.usage (tenant_id) values (${tenantId}) on conflict do nothing`,
  );
}

/** Réserve `size` octets si `used + reserved + size ≤ limit`, en une instruction (D-45). */
export async function reserve(tx: TenantDb, size: number, limit: number): Promise<boolean> {
  const result = await tx.execute(sql`
    update drive.usage set reserved_bytes = reserved_bytes + ${size}
     where used_bytes + reserved_bytes + ${size} <= ${limit}
    returning 1`);
  return result.rows.length === 1;
}

/**
 * Octets que cette personne a envoyés en 24 h, à l'heure près, transferts en cours compris. À lire après `reserve`,
 * dont le verrou sur la ligne du tenant met les envois simultanés l'un derrière l'autre.
 */
export async function sentLately(tx: TenantDb, userId: string): Promise<number> {
  const result = await tx.execute<{ bytes: string }>(sql`
    select ((select coalesce(sum(bytes), 0) from drive.sent_volumes
              where user_id = ${userId}::uuid and hour > now() - interval '24 hours')
          + (select coalesce(sum(size_bytes), 0) from drive.uploads
              where user_id = ${userId}::uuid))::text as bytes`);
  return Number(result.rows[0]?.bytes ?? 0);
}

/** À part : la requête suivante voit alors ce que la transaction attendue a écrit. */
async function lockUsage(tx: TenantDb): Promise<void> {
  await tx.execute(sql`select 1 from drive.usage for update`);
}

/** Inscrit un volume enregistré. Le verrou d'abord, comme `sentLately` : jamais deux ordres différents. */
async function recordSent(
  tx: TenantDb,
  tenantId: TenantId,
  userId: string,
  bytes: number,
): Promise<void> {
  if (bytes === 0) return;
  await lockUsage(tx);
  await tx.execute(sql`delete from drive.sent_volumes where hour <= now() - interval '24 hours'`);
  await tx.execute(sql`
    insert into drive.sent_volumes (tenant_id, user_id, hour, bytes)
    values (${tenantId}, ${userId}, date_trunc('hour', now()), ${bytes})
    on conflict (tenant_id, user_id, hour) do update set bytes = sent_volumes.bytes + excluded.bytes`);
}

/** Éléments du tenant, corbeille comprise ; les racines, une par personne, ne comptent pas. */
const NODE_COUNT = sql.raw(
  `coalesce(node_count, (select count(*) from drive.nodes where kind <> 'root'))`,
);

/** Vrai s'il reste de la place pour `n` éléments de plus ; ne réserve rien. */
export async function hasRoomFor(tx: TenantDb, n: number, limit: number): Promise<boolean> {
  const result = await tx.execute(
    sql`select 1 from drive.usage where ${NODE_COUNT} + ${n} <= ${limit}`,
  );
  return result.rows.length === 1;
}

/** Compte `n` éléments si le tenant y a droit, en une instruction ; à appeler **avant** de les créer. */
export async function addNodes(
  tx: TenantDb,
  tenantId: TenantId,
  n: number,
  limit: number,
): Promise<boolean> {
  await ensureUsage(tx, tenantId);
  // Sans lui, un premier comptage prendrait des éléments qu'une corbeille vidée au même moment efface.
  await lockUsage(tx);
  const result = await tx.execute(sql`
    update drive.usage set node_count = ${NODE_COUNT} + ${n}
     where ${NODE_COUNT} + ${n} <= ${limit}
    returning 1`);
  return result.rows.length === 1;
}

/** Retire des éléments déjà effacés dans cette transaction. Pas encore compté : reste nul. */
export async function removeNodes(tx: TenantDb, n: number): Promise<void> {
  if (n === 0) return;
  await lockUsage(tx);
  await tx.execute(
    sql`update drive.usage set node_count = greatest(0, node_count - ${n}) where node_count is not null`,
  );
}

/** Rend une réservation ; `commit` la convertit en espace utilisé. */
export async function release(tx: TenantDb, size: number, commit = false): Promise<void> {
  await tx.execute(sql`
    update drive.usage
       set reserved_bytes = reserved_bytes - ${size},
           used_bytes = used_bytes + ${commit ? size : 0}`);
}

/** Retire des octets de l'espace utilisé (contenus supprimés définitivement). */
export async function forget(tx: TenantDb, size: number): Promise<void> {
  if (size === 0) return;
  await tx.execute(sql`update drive.usage set used_bytes = used_bytes - ${size}`);
}

export async function usage(tx: TenantDb): Promise<{ used: number; reserved: number }> {
  const result = await tx.execute<{ used: string; reserved: string }>(
    sql`select used_bytes::text as used, reserved_bytes::text as reserved from drive.usage`,
  );
  const row = result.rows[0];
  return { used: Number(row?.used ?? 0), reserved: Number(row?.reserved ?? 0) };
}

/** Supprime les sessions expirées et rend leur réservation ; renvoie leurs contenus à effacer. */
export async function releaseExpired(tx: TenantDb): Promise<string[]> {
  const result = await tx.execute<{ blobId: string; sizeBytes: string; status: string }>(sql`
    delete from drive.uploads where expires_at < now()
    returning blob_id as "blobId", size_bytes::text as "sizeBytes", status`);
  const total = result.rows.reduce((sum, r) => sum + Number(r.sizeBytes), 0);
  if (result.rows.length > 0) await release(tx, total);
  return result.rows.filter((r) => r.status === 'receiving').map((r) => r.blobId);
}

/** Téléversements ouverts par l'utilisateur, sans les enregistrements de l'éditeur. */
export async function openSessions(tx: TenantDb, userId: string): Promise<number> {
  const result = await tx.execute<{ n: number }>(
    sql`select count(*)::int as n from drive.uploads
         where user_id = ${userId}::uuid and not edit`,
  );
  return result.rows[0]?.n ?? 0;
}

export async function insertUpload(
  tx: TenantDb,
  tenantId: TenantId,
  row: Omit<UploadRow, 'status' | 'expiresAt'>,
): Promise<UploadRow> {
  const result = await tx.execute<RawUpload>(sql`
    insert into drive.uploads
      (tenant_id, upload_id, user_id, parent_id, name, name_key, size_bytes, blob_id, expires_at)
    values (${tenantId}, ${row.uploadId}, ${row.userId}, ${row.parentId}, ${row.name},
            ${row.nameKey}, ${row.sizeBytes}, ${row.blobId}, now() + ${PENDING_TTL})
    returning ${COLUMNS}`);
  const inserted = result.rows[0];
  if (inserted === undefined) throw new Error('insertion de la session sans résultat');
  return toUpload(inserted);
}

/**
 * Réserve d'un enregistrement de l'éditeur (D-87), l'espace étant déjà réservé. Elle suit le sort des
 * téléversements (expiration, corbeille vidée), mais aucune route d'envoi ne l'atteint.
 */
export async function insertEditUpload(
  tx: TenantDb,
  tenantId: TenantId,
  row: {
    uploadId: string;
    userId: string;
    file: { nodeId: string; name: string; nameKey: string };
    sizeBytes: number;
    blobId: string;
  },
): Promise<void> {
  await tx.execute(sql`
    insert into drive.uploads
      (tenant_id, upload_id, user_id, parent_id, name, name_key, size_bytes, blob_id, status, edit,
       expires_at)
    values (${tenantId}, ${row.uploadId}, ${row.userId}, ${row.file.nodeId}, ${row.file.name},
            ${row.file.nameKey}, ${row.sizeBytes}, ${row.blobId}, 'receiving', true,
            now() + ${EDIT_TTL})`);
}

/** Une liste envoyée en un seul paramètre, quel que soit son nombre de lignes. */
const rowsOf = (rows: readonly object[]) => sql`${JSON.stringify(rows)}::jsonb`;

/**
 * Contenus qu'un travail va écrire (D-113), l'espace étant déjà réservé : clés connues avant l'écriture, rendues par
 * l'expiration si `core` s'arrête en route. Comme ceux de l'éditeur, aucune route d'envoi ne les atteint.
 */
export async function insertJobUploads(
  tx: TenantDb,
  tenantId: TenantId,
  userId: string,
  parentId: string,
  rows: readonly { blobId: string; name: string; nameKey: string; sizeBytes: number }[],
): Promise<void> {
  await tx.execute(sql`
    insert into drive.uploads
      (tenant_id, upload_id, user_id, parent_id, name, name_key, size_bytes, blob_id, status, edit,
       expires_at)
    select ${tenantId}, r."blobId", ${userId}, ${parentId}, r.name, r."nameKey", r."sizeBytes",
           r."blobId", 'receiving', true, now() + ${EDIT_TTL}
      from jsonb_to_recordset(${rowsOf(rows)})
           as r("blobId" uuid, name text, "nameKey" text, "sizeBytes" bigint)`);
}

/** Retire les sessions d'un travail et rend leur réservation ; dit combien restaient. */
export async function takeJobUploads(tx: TenantDb, blobIds: readonly string[]): Promise<number> {
  const result = await tx.execute<{ sizeBytes: string }>(sql`
    delete from drive.uploads
     where upload_id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(blobIds)}::jsonb))
    returning size_bytes::text as "sizeBytes"`);
  if (result.rows.length > 0) {
    await release(
      tx,
      result.rows.reduce((sum, r) => sum + Number(r.sizeBytes), 0),
    );
  }
  return result.rows.length;
}

/**
 * Parmi ces contenus, ceux qu'aucun fichier n'utilise : seuls à effacer après un échec. La validation finale a pu
 * passer alors que la connexion tombait.
 */
export async function unregistered(tx: TenantDb, blobIds: readonly string[]): Promise<string[]> {
  const result = await tx.execute<{ blobId: string }>(sql`
    select value as "blobId" from jsonb_array_elements_text(${JSON.stringify(blobIds)}::jsonb)
     where not exists (select from drive.blobs where blob_id = value::uuid)`);
  return result.rows.map((r) => r.blobId);
}

/** Contenus écrits par un travail, en attente d'analyse ; leur taille compte dans l'espace utilisé. */
export async function insertJobBlobs(
  tx: TenantDb,
  tenantId: TenantId,
  blobs: readonly { blobId: string; sizeBytes: number; sha256: string }[],
  by: { origin: BlobOrigin; userId: string },
): Promise<void> {
  await tx.execute(sql`
    insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, origin, created_by, scan_queued_at)
    select ${tenantId}, r."blobId", r."sizeBytes", decode(r.sha256, 'hex'), ${by.origin},
           ${by.userId}::uuid, now()
      from jsonb_to_recordset(${rowsOf(blobs)}) as r("blobId" uuid, "sizeBytes" bigint, sha256 text)`);
  const total = blobs.reduce((sum, b) => sum + b.sizeBytes, 0);
  await forget(tx, -total);
  await recordSent(tx, tenantId, by.userId, total);
  for (const { blobId } of blobs) await announceStored(tx, blobId);
}

export async function findUpload(
  tx: TenantDb,
  uploadId: string,
  userId: string,
): Promise<UploadRow | null> {
  const result = await tx.execute<RawUpload>(sql`
    select ${COLUMNS} from drive.uploads
     where upload_id = ${uploadId}::uuid and user_id = ${userId}::uuid and not edit
       and expires_at >= now()`);
  const row = result.rows[0];
  return row === undefined ? null : toUpload(row);
}

/**
 * Passe une session en attente à « en réception » et prolonge sa validité, en une instruction : de
 * deux requêtes simultanées, une seule réclame la session (l'autre attend le verrou de la ligne,
 * puis ne la trouve plus en attente). Rend null si la session n'est pas réclamable.
 */
export async function claimUpload(
  tx: TenantDb,
  uploadId: string,
  userId: string,
): Promise<UploadRow | null> {
  const result = await tx.execute<RawUpload>(sql`
    update drive.uploads set status = 'receiving', expires_at = now() + ${RECEIVING_TTL}
     where upload_id = ${uploadId}::uuid and user_id = ${userId}::uuid
       and status = 'pending' and not edit and expires_at >= now()
    returning ${COLUMNS}`);
  const row = result.rows[0];
  return row === undefined ? null : toUpload(row);
}

/** Vrai si un contenu enregistré porte cet identifiant (il ne faut alors pas l'effacer). */
export async function blobExists(tx: TenantDb, blobId: string): Promise<boolean> {
  const result = await tx.execute(sql`select 1 from drive.blobs where blob_id = ${blobId}::uuid`);
  return result.rows.length > 0;
}

export async function deleteUpload(tx: TenantDb, uploadId: string): Promise<UploadRow | null> {
  const result = await tx.execute<RawUpload>(
    sql`delete from drive.uploads where upload_id = ${uploadId}::uuid returning ${COLUMNS}`,
  );
  const row = result.rows[0];
  return row === undefined ? null : toUpload(row);
}

export async function insertBlob(
  tx: TenantDb,
  tenantId: TenantId,
  blob: {
    blobId: string;
    sizeBytes: number;
    sha256: Buffer;
    origin: BlobOrigin;
    /** Déposant : l'acteur qui crée le contenu (D-90). */
    createdBy: string | null;
  },
): Promise<void> {
  // Le contenu naît `pending` (valeur par défaut) et entre dans la file d'analyse dans la même transaction :
  // aucun instant où il existe sans statut ni événement (D-89).
  await tx.execute(sql`
    insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, origin, created_by, scan_queued_at)
    values (${tenantId}, ${blob.blobId}, ${blob.sizeBytes}, ${blob.sha256}, ${blob.origin},
            ${blob.createdBy}::uuid, now())`);
  if (blob.createdBy !== null) await recordSent(tx, tenantId, blob.createdBy, blob.sizeBytes);
  await announceStored(tx, blob.blobId);
}
