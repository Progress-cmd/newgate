import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { assertModuleName } from './identifiers.ts';
import { parseTenantId, type TenantId } from './tenant.ts';

export interface ModuleDatabase {
  /** Exécute fn dans une transaction limitée au tenant donné (RLS). Seule porte d'accès aux données. */
  withTenant<R>(tenantId: TenantId, fn: (db: NodePgDatabase) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

/**
 * Base d'un module : un pool dédié, connecté avec le rôle ng_<module> (droits sur son seul schéma).
 * Le pool n'est jamais exposé : toute requête passe par withTenant.
 */
export function createModuleDatabase(opts: {
  module: string;
  connectionString: string;
  poolSize?: number;
}): ModuleDatabase {
  assertModuleName(opts.module);
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.poolSize ?? 5,
    application_name: `newgate:${opts.module}`,
  });

  return {
    async withTenant(tenantId, fn) {
      // Revalidation à l'exécution : le type TenantId ne protège pas des appels non typés.
      const tenant = parseTenantId(tenantId);
      const client = await pool.connect();
      try {
        await client.query('begin');
        try {
          await client.query(`select set_config('app.tenant_id', $1, true)`, [tenant]);
          const result = await fn(drizzle(client));
          await client.query('commit');
          return result;
        } catch (error) {
          await client.query('rollback');
          throw error;
        }
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}
