// Table mail.redirects (D-105). Toujours dans une transaction withTenant (RLS).
import type { TenantDb } from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { CODE_ATTEMPTS, CODE_TTL_MINUTES } from '../domain/redirect.ts';

export type RedirectRow = {
  id: string;
  address: string;
  destination: string;
  keepCopy: boolean;
  state: 'pending' | 'active';
  /** Avis de mise en place déjà écrit dans la boîte. */
  notified: boolean;
};

const COLUMNS = sql`id, address, destination, keep_copy as "keepCopy", state,
  notified_at is not null as "notified"`;

export async function listRedirects(tx: TenantDb, userId: string): Promise<RedirectRow[]> {
  const { rows } = await tx.execute<RedirectRow>(sql`
    select ${COLUMNS} from mail.redirects where user_id = ${userId} order by created_at, id`);
  return rows;
}

/** Demande une redirection : l'ancienne de la même adresse, s'il y en a une, est remplacée. */
export async function requestRedirect(
  tx: TenantDb,
  row: {
    tenantId: string;
    userId: string;
    id: string;
    address: string;
    destination: string;
    keepCopy: boolean;
    codeHash: string;
  },
): Promise<void> {
  await tx.execute(
    sql`delete from mail.redirects where user_id = ${row.userId} and address = ${row.address}`,
  );
  await tx.execute(sql`
    insert into mail.redirects
      (tenant_id, id, user_id, address, destination, keep_copy, code_hash, code_expires_at)
    values (${row.tenantId}, ${row.id}, ${row.userId}, ${row.address}, ${row.destination},
      ${row.keepCopy}, ${row.codeHash}, now() + make_interval(mins => ${CODE_TTL_MINUTES}))`);
}

/** Compte un essai et rend l'empreinte à comparer ; null si le code est expiré ou épuisé. */
export async function takeAttempt(
  tx: TenantDb,
  userId: string,
  id: string,
): Promise<string | null> {
  const { rows } = await tx.execute<{ codeHash: string }>(sql`
    update mail.redirects set attempts = attempts + 1
    where user_id = ${userId} and id = ${id} and state = 'pending'
      and attempts < ${CODE_ATTEMPTS} and code_expires_at > now()
    returning code_hash as "codeHash"`);
  return rows[0]?.codeHash ?? null;
}

export async function activateRedirect(tx: TenantDb, userId: string, id: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    update mail.redirects set state = 'active', code_hash = null, code_expires_at = null
    where user_id = ${userId} and id = ${id} and state = 'pending' returning id`);
  return rows.length > 0;
}

export async function setKeepCopy(
  tx: TenantDb,
  userId: string,
  id: string,
  keepCopy: boolean,
): Promise<void> {
  await tx.execute(sql`
    update mail.redirects set keep_copy = ${keepCopy} where user_id = ${userId} and id = ${id}`);
}

export async function markNotified(tx: TenantDb, userId: string, id: string): Promise<void> {
  await tx.execute(sql`
    update mail.redirects set notified_at = now() where user_id = ${userId} and id = ${id}`);
}

export async function deleteRedirect(tx: TenantDb, userId: string, id: string): Promise<void> {
  await tx.execute(sql`delete from mail.redirects where user_id = ${userId} and id = ${id}`);
}
