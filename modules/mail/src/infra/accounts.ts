// Requêtes du schéma mail. Toujours appelées dans une transaction withTenant (RLS).
import type { TenantDb } from '@newgate/platform';
import { sql } from 'drizzle-orm';

export type AccountRow = {
  accountName: string;
  stalwartAccountId: string | null;
  status: 'active' | 'disabled';
};

export async function findAccount(tx: TenantDb, userId: string): Promise<AccountRow | null> {
  const { rows } = await tx.execute<AccountRow>(sql`
    select account_name as "accountName", stalwart_account_id as "stalwartAccountId", status
    from mail.accounts where user_id = ${userId}`);
  return rows[0] ?? null;
}

/**
 * Crée la ligne si elle manque. Tout conflit est ignoré : celui de la clé primaire (appel
 * concurrent) comme celui du nom de compte (déjà pris sous un autre tenant) ; l'appelant relit.
 */
export async function insertAccount(
  tx: TenantDb,
  tenantId: string,
  userId: string,
  accountName: string,
): Promise<void> {
  await tx.execute(sql`
    insert into mail.accounts (tenant_id, user_id, account_name)
    values (${tenantId}, ${userId}, ${accountName})
    on conflict do nothing`);
}

/** Fixe l'identifiant JMAP s'il manque ; rend true pour le seul appelant qui l'a fixé. */
export async function setStalwartAccountId(
  tx: TenantDb,
  userId: string,
  stalwartAccountId: string,
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    update mail.accounts set stalwart_account_id = ${stalwartAccountId}
    where user_id = ${userId} and stalwart_account_id is null
    returning user_id`);
  return rows.length > 0;
}

/** Fuseau où les jours de la réponse d'absence ont été choisis. */
export async function absenceTimeZoneOf(tx: TenantDb, userId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ timeZone: string | null }>(sql`
    select absence_time_zone as "timeZone" from mail.accounts where user_id = ${userId}`);
  return rows[0]?.timeZone ?? null;
}

export async function setAbsenceTimeZone(
  tx: TenantDb,
  userId: string,
  timeZone: string,
): Promise<void> {
  await tx.execute(sql`
    update mail.accounts set absence_time_zone = ${timeZone} where user_id = ${userId}`);
}

/**
 * Change l'état du compte ; rend sa ligne, ou null s'il n'existe pas dans ce tenant. Désactivé, sa
 * coupure reste à finir dans Stalwart : finishCut.
 */
export async function setAccountStatus(
  tx: TenantDb,
  userId: string,
  status: AccountRow['status'],
): Promise<AccountRow | null> {
  const { rows } = await tx.execute<AccountRow>(sql`
    update mail.accounts set status = ${status}, cut_pending = ${status === 'disabled'}
    where user_id = ${userId}
    returning account_name as "accountName", stalwart_account_id as "stalwartAccountId", status`);
  return rows[0] ?? null;
}

/** Plus rien d'ouvert dans Stalwart. Sans effet si le compte a été rétabli entre-temps. */
export async function finishCut(tx: TenantDb, userId: string): Promise<void> {
  await tx.execute(sql`
    update mail.accounts set cut_pending = false
    where user_id = ${userId} and status = 'disabled'`);
}
