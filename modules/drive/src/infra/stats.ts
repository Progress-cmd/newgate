// Compteurs d'usage par jour UTC, dans la transaction qui émet le ticket. Toujours dans une transaction withTenant.
import type { TenantDb, TenantId } from '@newgate/platform';
import { sql } from 'drizzle-orm';

export type IssuedCounter = 'downloads' | 'previews_image' | 'previews_pdf' | 'previews_text';

export async function countIssued(
  tx: TenantDb,
  tenantId: TenantId,
  counter: IssuedCounter,
): Promise<void> {
  // Nom de colonne pris dans la liste fermée du type, jamais d'une donnée reçue.
  const column = sql.identifier(counter);
  await tx.execute(sql`
    insert into drive.daily_stats as s (tenant_id, day, ${column})
    values (${tenantId}, (now() at time zone 'utc')::date, 1)
    on conflict (tenant_id, day) do update set ${column} = s.${column} + 1`);
}
