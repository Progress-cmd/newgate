import { DrizzleQueryError, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { Logger } from 'pino';
import { createLogger } from '../logger.ts';
import { assertModuleName } from './identifiers.ts';
import { parseTenantId, type TenantId } from './tenant.ts';

const { escapeLiteral } = pg;

/** Transaction drizzle limitée à un tenant. `tx.transaction()` y crée un point de sauvegarde. */
export type TenantDb = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

export interface ModuleDatabase {
  /** Exécute fn dans une transaction limitée au tenant donné (RLS). Seule porte d'accès aux données. */
  withTenant<R>(tenantId: TenantId, fn: (db: TenantDb) => Promise<R>): Promise<R>;
  /** Vérifie que la base répond (`select 1`, hors tenant) : sonde de disponibilité. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Erreur de base de données « assainie » : ni valeurs liées, ni texte SQL, ni cause.
 * Les messages de drizzle (« params: … ») et de Postgres (« invalid input syntax …: "valeur" »)
 * peuvent contenir des secrets ou des données personnelles : ils ne doivent pas atteindre les logs.
 */
export class DatabaseQueryError extends Error {
  readonly sqlState: string | undefined;
  readonly table: string | undefined;
  readonly constraint: string | undefined;

  constructor(pgError: {
    code?: string | undefined;
    table?: string | undefined;
    constraint?: string | undefined;
  }) {
    super(`Requête refusée par la base (SQLSTATE ${pgError.code ?? 'inconnu'})`);
    this.name = 'DatabaseQueryError';
    this.sqlState = pgError.code;
    this.table = pgError.table;
    this.constraint = pgError.constraint;
  }
}

function sanitize(error: unknown): unknown {
  const root = error instanceof DrizzleQueryError ? error.cause : error;
  if (root instanceof TransactionClosedError) return root;
  if (root instanceof pg.DatabaseError) return new DatabaseQueryError(root);
  if (error instanceof DrizzleQueryError) return new DatabaseQueryError({});
  return error; // erreur du code métier : inchangée
}

export class TransactionClosedError extends Error {
  constructor() {
    super('transaction terminée : la référence fournie par withTenant ne peut plus être utilisée');
    this.name = 'TransactionClosedError';
  }
}

const QUERY_TIMEOUT_MS = 5 * 60_000;

/** Délai `query_timeout` de pg dépassé : pas de code, seulement ce message. */
function isReadTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === 'Query read timeout';
}

type QueryArg = string | (pg.QueryConfig & { queryMode?: 'extended' });

/**
 * Enveloppe la connexion passée au code métier :
 * - toute requête part en protocole étendu, qui refuse les requêtes multiples, même sans paramètre ;
 * - la référence devient inutilisable dès la fin de la transaction (pas de requête sur une connexion
 *   rendue au pool, donc potentiellement déjà réattribuée à un autre tenant) ;
 * - quand le serveur s'est tu, plus rien ne lui est envoyé : le `rollback` de drizzle attendrait encore autant.
 */
function guard(client: pg.PoolClient): {
  proxy: pg.PoolClient;
  revoke: () => void;
  isSilent: () => boolean;
} {
  let open = true;
  let silence: Error | undefined;
  const query = (arg: QueryArg, values?: unknown[]): Promise<pg.QueryResult> => {
    if (!open) return Promise.reject(new TransactionClosedError());
    if (silence) return Promise.reject(silence);
    const config = typeof arg === 'string' ? { text: arg } : arg;
    return client
      .query({
        ...config,
        ...(values === undefined ? {} : { values }),
        queryMode: 'extended',
      } as pg.QueryConfig)
      .catch((error: unknown) => {
        if (isReadTimeout(error)) silence = error as Error;
        throw error;
      });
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
    isSilent: () => silence !== undefined,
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
  logger?: Logger;
  /** Délai d'obtention d'une connexion (établissement ou attente du pool). Défaut : 5000 ms. */
  connectionTimeoutMillis?: number;
  /**
   * Durée maximale d'une requête, attente d'un verrou comprise. Défaut : 5 minutes, au-dessus de la plus longue
   * attendue (vider une corbeille : environ 0,3 ms par élément). Une vue pose la sienne, plus courte.
   */
  queryTimeoutMillis?: number;
}): ModuleDatabase {
  assertModuleName(opts.module);
  const logger = opts.logger ?? createLogger({ name: `db:${opts.module}` });
  const queryTimeout = opts.queryTimeoutMillis ?? QUERY_TIMEOUT_MS;
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: opts.poolSize ?? 5,
    application_name: `newgate:${opts.module}`,
    // Sans délai, un serveur qui ne répond pas bloquerait l'appelant indéfiniment (pg : infini par défaut).
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? 5000,
    // Postgres arrête lui-même la requête. Le délai de pg, un peu plus long, sert si le serveur ne répond plus.
    statement_timeout: queryTimeout,
    query_timeout: Math.ceil(queryTimeout * 1.1),
  });
  // Connexion inactive coupée (redémarrage, bascule, délai) : pg-pool la retire et émet 'error'.
  // Sans écouteur, l'événement ferait planter le processus entier.
  pool.on('error', (error) => {
    logger.warn({ sqlState: (error as { code?: string }).code }, 'connexion inactive perdue');
  });

  return {
    async withTenant(tenantId, fn) {
      // Revalidation à l'exécution : le type TenantId ne protège pas des appels non typés.
      const tenant = parseTenantId(tenantId);
      const client = await pool.connect();
      const { proxy, revoke, isSilent } = guard(client);
      let broken = false;
      try {
        // Vraie transaction drizzle : un tx.transaction() imbriqué devient un point de sauvegarde
        // au lieu de valider la transaction englobante.
        return await drizzle(proxy).transaction(async (tx) => {
          // SET LOCAL est une instruction, pas une expression : impossible à injecter dans une requête.
          // La valeur est un UUID validé ; set_config est par ailleurs interdit aux rôles de module.
          await tx.execute(sql.raw(`set local app.tenant_id = ${escapeLiteral(tenant)}`));
          return fn(tx);
        });
      } catch (error) {
        if (isSilent()) broken = true;
        else {
          try {
            // Sans effet si drizzle a déjà annulé ; échoue si la connexion est inutilisable.
            await client.query('rollback');
          } catch {
            broken = true;
          }
        }
        throw sanitize(error);
      } finally {
        revoke();
        // Connexion dans un état incertain : on la détruit au lieu de la rendre au pool.
        client.release(broken);
      }
    },
    async ping() {
      await pool.query('select 1');
    },
    async close() {
      await pool.end();
    },
  };
}
