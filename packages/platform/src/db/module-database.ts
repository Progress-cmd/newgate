import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { assertModuleName } from './identifiers.ts';
import { parseTenantId, type TenantId } from './tenant.ts';

const { escapeLiteral } = pg;

export interface ModuleDatabase {
  /** Exécute fn dans une transaction limitée au tenant donné (RLS). Seule porte d'accès aux données. */
  withTenant<R>(tenantId: TenantId, fn: (db: NodePgDatabase) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

export class TransactionClosedError extends Error {
  constructor() {
    super('transaction terminée : la référence fournie par withTenant ne peut plus être utilisée');
    this.name = 'TransactionClosedError';
  }
}

type QueryArg = string | (pg.QueryConfig & { queryMode?: 'extended' });

/**
 * Enveloppe la connexion passée au code métier :
 * - toute requête part en protocole étendu, qui refuse les requêtes multiples, même sans paramètre ;
 * - la référence devient inutilisable dès la fin de la transaction (pas de requête sur une connexion
 *   rendue au pool, donc potentiellement déjà réattribuée à un autre tenant).
 */
function guard(client: pg.PoolClient): { proxy: pg.PoolClient; revoke: () => void } {
  let open = true;
  const query = (arg: QueryArg, values?: unknown[]): Promise<pg.QueryResult> => {
    if (!open) return Promise.reject(new TransactionClosedError());
    const config = typeof arg === 'string' ? { text: arg } : arg;
    return client.query({
      ...config,
      ...(values === undefined ? {} : { values }),
      queryMode: 'extended',
    } as pg.QueryConfig);
  };
  const proxy = new Proxy(client, {
    get(target, prop) {
      if (prop === 'query') return query;
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return {
    proxy,
    revoke: () => {
      open = false;
    },
  };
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
      const { proxy, revoke } = guard(client);
      let broken = false;
      try {
        await client.query('begin');
        try {
          // SET LOCAL est une instruction, pas une expression : impossible à injecter dans une requête.
          // La valeur est un UUID validé ; set_config est par ailleurs interdit aux rôles de module.
          await client.query(`set local app.tenant_id = ${escapeLiteral(tenant)}`);
          const result = await fn(drizzle(proxy));
          revoke();
          await client.query('commit');
          return result;
        } catch (error) {
          revoke();
          try {
            await client.query('rollback');
          } catch {
            broken = true;
          }
          throw error;
        }
      } finally {
        // Connexion dans un état incertain : on la détruit au lieu de la rendre au pool.
        client.release(broken);
      }
    },
    async close() {
      await pool.end();
    },
  };
}
