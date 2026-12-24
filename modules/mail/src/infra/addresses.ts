// Table mail.addresses (D-105). Toujours dans une transaction withTenant (RLS).
import type { TenantDb } from '@newgate/platform';
import { sql } from 'drizzle-orm';

export type AddressRow = {
  id: string;
  userId: string;
  address: string;
  state: 'pending' | 'active' | 'retired';
};

const COLUMNS = sql`id, user_id as "userId", address, state`;

export async function listAddresses(tx: TenantDb, userId: string): Promise<AddressRow[]> {
  const { rows } = await tx.execute<AddressRow>(sql`
    select ${COLUMNS} from mail.addresses where user_id = ${userId} order by created_at, id`);
  return rows;
}

export type KeptAddress = {
  userId: string;
  address: string;
  /** Faux : retirée ou pas encore posée ; le déploiement ne la pose pas. */
  live: boolean;
  suspended: boolean;
};

/** Adresses de tout le tenant, retirées comprises, pour les comptes déjà ouverts dans Stalwart. */
export async function listKeptAddresses(tx: TenantDb): Promise<KeptAddress[]> {
  const { rows } = await tx.execute<KeptAddress>(sql`
    select a.user_id as "userId", a.address, a.state = 'active' as live,
      c.status <> 'active' as suspended
    from mail.addresses a
    join mail.accounts c on c.tenant_id = a.tenant_id and c.user_id = a.user_id
    where c.stalwart_account_id is not null
    order by a.created_at, a.id`);
  return rows;
}

/** Verrou de l'utilisateur, le temps de compter puis d'ajouter. */
export async function lockAccount(tx: TenantDb, userId: string): Promise<void> {
  await tx.execute(sql`select 1 from mail.accounts where user_id = ${userId} for update`);
}

/** Réserve une adresse ; rend false si elle est prise, par n'importe qui sur l'instance. */
export async function insertAddress(
  tx: TenantDb,
  row: { tenantId: string; id: string; userId: string; address: string },
): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    insert into mail.addresses (tenant_id, id, user_id, address)
    values (${row.tenantId}, ${row.id}, ${row.userId}, ${row.address})
    on conflict (address) do nothing returning id`);
  return rows.length > 0;
}

export async function setAddressState(
  tx: TenantDb,
  id: string,
  state: AddressRow['state'],
): Promise<void> {
  await tx.execute(sql`update mail.addresses set state = ${state} where id = ${id}`);
}

/** Sans effet si l'état a changé entre-temps. */
export async function activatePending(tx: TenantDb, id: string): Promise<void> {
  await tx.execute(sql`
    update mail.addresses set state = 'active' where id = ${id} and state = 'pending'`);
}

export async function deletePending(tx: TenantDb, id: string): Promise<void> {
  await tx.execute(sql`delete from mail.addresses where id = ${id} and state = 'pending'`);
}

/** Retire la réservation de cette adresse à toute autre personne du tenant que `keptBy`. */
export async function releaseAddress(tx: TenantDb, address: string, keptBy: string): Promise<void> {
  await tx.execute(sql`
    delete from mail.addresses where address = ${address} and user_id <> ${keptBy}`);
}
