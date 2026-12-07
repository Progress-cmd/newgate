import { sql } from 'drizzle-orm';
import pg from 'pg';
import { moduleSchema } from './identifiers.ts';
import type { TenantDb } from './module-database.ts';

const { escapeIdentifier } = pg;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Type d'événement invalide : attendu `<module>.<entité>.<action>`, en minuscules. */
export class InvalidEventTypeError extends Error {
  constructor(module: string, type: string) {
    super(
      `Type d'événement invalide pour ${module} : ${type} (attendu ${module}.<entité>.<action>)`,
    );
    this.name = 'InvalidEventTypeError';
  }
}

export interface OutboxEvent {
  id: string;
  tenantId: string;
  type: string;
  payload: unknown;
  createdAt: string;
  attempts: number;
}

/** Gestionnaire d'un type d'événement, exécuté par le worker. Doit être idempotent : livraison au moins une fois (D-36). */
export type EventHandler = (event: OutboxEvent) => Promise<void>;

/** Gestionnaires indexés par type d'événement (`<module>.<entité>.<action>`). */
export type EventHandlers = Readonly<Record<string, readonly EventHandler[]>>;

/**
 * Publie un événement dans l'outbox du module, dans la transaction de l'appelant (même commit que
 * les écritures métier). Le tenant est celui de la session : il ne peut pas être choisi.
 * Le payload ne doit contenir que des identifiants, pas de données personnelles (D-31).
 */
export async function publishEvent(
  tx: TenantDb,
  module: string,
  event: { type: string; payload: Record<string, unknown> },
): Promise<void> {
  const schema = moduleSchema(module);
  const [prefix, entity, action, ...rest] = event.type.split('.');
  const part = /^[a-z][a-z_]*$/;
  if (
    prefix !== module ||
    entity === undefined ||
    action === undefined ||
    rest.length > 0 ||
    !part.test(entity) ||
    !part.test(action)
  ) {
    throw new InvalidEventTypeError(module, event.type);
  }
  await tx.execute(
    sql`insert into ${sql.identifier(schema)}.outbox (type, payload) values (${event.type}, ${JSON.stringify(event.payload)}::jsonb)`,
  );
}

export interface OutboxRelay {
  /** Réserve jusqu'à `limit` événements libres (ou dont le bail a expiré) pour `leaseSeconds`. */
  claim(limit: number, leaseSeconds: number): Promise<OutboxEvent[]>;
  /** Supprime les événements traités. */
  ack(ids: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  type: string;
  payload: unknown;
  created_at: Date;
  attempts: number;
}

/** Relais de l'outbox d'un module, connecté avec le rôle ngr_<module> (utilisé par le worker). */
export function createOutboxRelay(opts: {
  module: string;
  connectionString: string;
  /** Délai d'établissement d'une connexion. Défaut : 5000 ms. */
  connectionTimeoutMillis?: number;
  /** Délai maximal d'une requête du relais. Défaut : 30000 ms. */
  queryTimeoutMillis?: number;
}): OutboxRelay {
  const table = `${escapeIdentifier(moduleSchema(opts.module))}.outbox`;
  // Délais explicites : une base qui ne répond pas ne doit pas bloquer le worker sur les autres modules.
  const pool = new pg.Pool({
    connectionString: opts.connectionString,
    max: 2,
    connectionTimeoutMillis: opts.connectionTimeoutMillis ?? 5000,
    query_timeout: opts.queryTimeoutMillis ?? 30_000,
  });
  pool.on('error', () => {
    // Connexion inactive coupée : le pool en ouvrira une autre.
  });
  return {
    async claim(limit, leaseSeconds) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit');
      if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1) throw new RangeError('leaseSeconds');
      const { rows } = await pool.query<OutboxRow>(
        `update ${table} o
            set claimed_until = now() + make_interval(secs => $2), attempts = o.attempts + 1
          where o.id in (select id from ${table}
                          where claimed_until is null or claimed_until < now()
                          order by id limit $1
                          for update skip locked)
          returning o.id, o.tenant_id, o.type, o.payload, o.created_at, o.attempts`,
        [limit, leaseSeconds],
      );
      return rows
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((r) => ({
          id: r.id,
          tenantId: r.tenant_id,
          type: r.type,
          payload: r.payload,
          createdAt: r.created_at.toISOString(),
          attempts: r.attempts,
        }));
    },
    async ack(ids) {
      if (ids.length === 0) return;
      if (!ids.every((id) => UUID.test(id))) throw new TypeError('identifiant invalide');
      await pool.query(`delete from ${table} where id = any($1::uuid[])`, [ids]);
    },
    close: () => pool.end(),
  };
}
