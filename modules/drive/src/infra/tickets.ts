// Requêtes des tickets de téléchargement (D-46) et d'aperçu (D-94). Toujours dans une transaction withTenant.
import type { TenantDb, TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';

/** Un ticket ne sert qu'à l'usage pour lequel il a été émis. */
export type TicketPurpose = 'download' | 'preview';

/** Tickets expirés effacés à chaque émission : plus qu'il n'en naît, sans jamais retarder celui qui attend. */
const PURGE_BATCH = 100;

export async function insertTicket(
  tx: TenantDb,
  tenantId: TenantId,
  t: {
    hash: Buffer;
    userId: string;
    nodeId: string;
    blobId: string;
    ttlSeconds: number;
    purpose: TicketPurpose;
  },
): Promise<Date> {
  const result = await tx.execute<{ expiresAt: string | Date }>(sql`
    insert into drive.download_tickets (tenant_id, ticket_hash, user_id, node_id, blob_id, purpose, expires_at)
    values (${tenantId}, ${t.hash}, ${t.userId}, ${t.nodeId}, ${t.blobId}, ${t.purpose},
            now() + make_interval(secs => ${t.ttlSeconds}))
    returning expires_at as "expiresAt"`);
  const at = result.rows[0]?.expiresAt;
  if (at === undefined) throw new Error('insertion du ticket sans résultat');
  // Un ticket expiré ne sert plus à rien (useTicket). En dernier et sans attendre une ligne prise ailleurs : un
  // effacement de fichier, qui emporte ses tickets, peut être en cours.
  await tx.execute(sql`
    delete from drive.download_tickets
     where tenant_id = ${tenantId} and ticket_hash in (
       select ticket_hash from drive.download_tickets
        where tenant_id = ${tenantId} and expires_at <= now()
        order by expires_at limit ${PURGE_BATCH}
          for update skip locked)`);
  return at instanceof Date ? at : new Date(at);
}

/** Compte une requête sur un ticket valide de cet usage ; null s'il est inconnu, d'un autre usage, expiré ou épuisé. */
export async function useTicket(
  tx: TenantDb,
  hash: Buffer,
  maxUses: number,
  purpose: TicketPurpose,
): Promise<{ userId: string; nodeId: string; blobId: string } | null> {
  const result = await tx.execute<{ userId: string; nodeId: string; blobId: string }>(sql`
    update drive.download_tickets set uses = uses + 1
     where ticket_hash = ${hash} and purpose = ${purpose} and expires_at > now() and uses < ${maxUses}
    returning user_id as "userId", node_id as "nodeId", blob_id as "blobId"`);
  return result.rows[0] ?? null;
}

/**
 * Contenu courant d'un fichier, dont la ligne est gardée jusqu'à la fin de la transaction : un
 * enregistrement en cours, qui la verrouille avant de remplacer le contenu et d'élaguer les versions
 * (replaceContent), est attendu. Le ticket cite alors le nouveau contenu, ou une version qui existe
 * encore. À prendre avant toute lecture de version : dans l'autre ordre, la demande et
 * l'enregistrement s'attendraient l'un l'autre (interblocage, l'un des deux tué).
 */
export async function currentBlob(tx: TenantDb, nodeId: string): Promise<string | null> {
  const result = await tx.execute<{ blobId: string }>(sql`
    select blob_id as "blobId" from drive.nodes
     where node_id = ${nodeId}::uuid and kind = 'file'
       for share`);
  return result.rows[0]?.blobId ?? null;
}

/** Ce contenu, avec son empreinte (ETag), s'il est le courant du fichier ou une de ses versions. */
export async function fileContent(
  tx: TenantDb,
  nodeId: string,
  blobId: string,
): Promise<{ blobId: string; sizeBytes: number; sha256: string } | null> {
  const result = await tx.execute<{ blobId: string; sizeBytes: string; sha256: string }>(sql`
    select b.blob_id as "blobId", b.size_bytes::text as "sizeBytes",
           encode(b.sha256, 'hex') as sha256
      from drive.blobs b
     where b.blob_id = ${blobId}::uuid
       and (exists (select 1 from drive.nodes n where n.tenant_id = b.tenant_id
                      and n.node_id = ${nodeId}::uuid and n.blob_id = b.blob_id)
         or exists (select 1 from drive.versions v where v.tenant_id = b.tenant_id
                      and v.node_id = ${nodeId}::uuid and v.blob_id = b.blob_id))`);
  const row = result.rows[0];
  return row === undefined ? null : { ...row, sizeBytes: Number(row.sizeBytes) };
}
