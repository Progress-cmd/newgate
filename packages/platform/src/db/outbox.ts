import { sql } from 'drizzle-orm';
import pg from 'pg';
import { moduleSchema } from './identifiers.ts';
import type { TenantDb } from './module-database.ts';

const { escapeIdentifier } = pg;
/** Plus long délai d'un événement différé : un an. */
const MAX_DELAY_SECONDS = 365 * 86_400;
/** Longueur maximale du nom d'erreur gardé dans la file des échecs (contrainte de la colonne). */
const MAX_ERROR_NAME = 128;
/** Tentatives avant la file des échecs : à la 10e, l'événement n'est plus réclamé (D-91). */
export const MAX_ATTEMPTS = 10;
/** Baux expirés traités par page du balayage. */
const SWEEP_PAGE = 1000;

/** Délai avant la reprise après la `attempts`-ième tentative : 1, 2, 4… minutes, au plus une heure (D-91). */
export function retryDelaySeconds(attempts: number): number {
  const exponent = Math.min(Math.max(attempts, 1) - 1, 6);
  return Math.min(60 * 2 ** exponent, 3600);
}

/** Nom d'erreur fixe d'un événement dont le bail a expiré sans échec capté (processus tué, gestionnaire muet). */
export const LEASE_EXPIRED = 'lease-expired';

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
 * `delaySeconds` diffère l'événement : le relais ne le réclame qu'à partir de cette échéance (D-91).
 */
export async function publishEvent(
  tx: TenantDb,
  module: string,
  event: { type: string; payload: Record<string, unknown>; delaySeconds?: number },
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
  const delay = event.delaySeconds;
  if (delay === undefined) {
    await tx.execute(
      sql`insert into ${sql.identifier(schema)}.outbox (type, payload) values (${event.type}, ${JSON.stringify(event.payload)}::jsonb)`,
    );
    return;
  }
  assertDelay(delay);
  await tx.execute(
    sql`insert into ${sql.identifier(schema)}.outbox (type, payload, available_at) values (${event.type}, ${JSON.stringify(event.payload)}::jsonb, now() + make_interval(secs => ${delay}))`,
  );
}

/** Page du balayage des baux expirés : sert l'index `outbox_claimed_idx` (voir `provisionModule`). */
export function sweepStatement(table: string): string {
  return `select id, attempts from ${table}
          where failed_at is null and claimed_until < now() limit ${String(SWEEP_PAGE)}`;
}

/**
 * Types d'événements présents dans l'outbox et pas dans `$1` (exclus), par un balayage « saute-types » de l'index
 * `(type, id)` : une lecture par type, pas par événement. Sert la voie par défaut, qui exclut les types des autres
 * voies : sans lui, la réclamation parcourt en tête d'id les dizaines de milliers de rescans d'un rattrapage.
 */
export function kindsStatement(table: string): string {
  return `with recursive kinds as (
            (select type from ${table} where failed_at is null order by type limit 1)
            union all
            select (select o.type from ${table} o where o.failed_at is null and o.type > k.type
                     order by o.type limit 1)
              from kinds k where k.type is not null)
          select type from kinds where type is not null and not (type = any($1::text[]))`;
}

/**
 * Réclamation d'un lot. `priorityOnly` : types prioritaires seulement (index `(type, id)`), sinon les autres, par la
 * clé primaire. `kinds` : se limite aux types de `$6` (liste de `kindsStatement`) : le planificateur connaît alors leur
 * fréquence et passe par l'index. Paramètres : limite, bail, types, types exclus, types prioritaires, [types].
 */
export function claimStatement(
  table: string,
  opts: { priorityOnly: boolean; kinds: boolean },
): string {
  return `update ${table} o
          set claimed_until = now() + make_interval(secs => $2), attempts = o.attempts + 1
        where o.id in (select id from ${table}
                        where failed_at is null and available_at <= now()
                          and (claimed_until is null or claimed_until < now())
                          and ($3::text[] is null or type = any($3))
                          and ($4::text[] is null or not (type = any($4)))
                          and ${opts.priorityOnly ? 'type = any($5::text[])' : 'not (type = any($5::text[]))'}
                          ${opts.kinds ? 'and type = any($6::text[])' : ''}
                        order by id limit $1
                        for update skip locked)
        returning o.id, o.tenant_id, o.type, o.payload, o.created_at, o.attempts`;
}

/** Choix des événements qu'une voie réclame (D-89, D-91). Sans champ : tous les événements livrables. */
export interface ClaimFilter {
  /** Seulement ces types. */
  types?: readonly string[];
  /** Tous sauf ces types : la voie par défaut laisse les types des autres voies. */
  excludeTypes?: readonly string[];
  /** Réclamés avant les autres types de la voie (D-89 : dépôts avant rattrapage). */
  priorityTypes?: readonly string[];
}

/** Événement dans la file des échecs : plus jamais réclamé tant qu'on ne l'a pas remis en circulation. */
export interface FailedEvent {
  id: string;
  tenantId: string;
  type: string;
  attempts: number;
  failedAt: string;
  /** Nom de l'erreur du gestionnaire, jamais son message. */
  lastError: string;
}

export interface OutboxRelay {
  /**
   * Réserve jusqu'à `limit` événements livrables (libres ou dont le bail a expiré, échéance passée, hors file
   * des échecs) pour `leaseSeconds`.
   */
  claim(limit: number, leaseSeconds: number, filter?: ClaimFilter): Promise<OutboxEvent[]>;
  /** Supprime les événements traités. */
  ack(ids: readonly string[]): Promise<void>;
  /** Échec : l'événement revient après `delaySeconds` (reprise espacée). */
  retryLater(id: string, delaySeconds: number): Promise<void>;
  /** File des échecs : plus jamais réclamé. `errorName` : 128 caractères au plus (le nom, pas le message). */
  bury(id: string, errorName: string): Promise<void>;
  /** Événements de la file des échecs, tous tenants, les plus anciens d'abord. */
  listFailed(limit: number): Promise<FailedEvent[]>;
  /** Parmi ces identifiants, ceux qui sont dans la file des échecs (sans limite de page). */
  findFailed(ids: readonly string[]): Promise<FailedEvent[]>;
  /** Remet en circulation des événements de la file : `attempts` à 0, `failed_at` nul. Renvoie le nombre remis. */
  retryFailed(ids: readonly string[]): Promise<number>;
  /** Supprime des événements de la file des échecs. Renvoie le nombre supprimé. */
  discardFailed(ids: readonly string[]): Promise<number>;
  countFailed(): Promise<number>;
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

const toFailedEvent = (r: FailedRow): FailedEvent => ({
  id: r.id,
  tenantId: r.tenant_id,
  type: r.type,
  attempts: r.attempts,
  failedAt: r.failed_at.toISOString(),
  lastError: r.last_error ?? '',
});

interface FailedRow {
  id: string;
  tenant_id: string;
  type: string;
  attempts: number;
  failed_at: Date;
  last_error: string | null;
}

const assertUuids = (ids: readonly string[]): void => {
  if (!ids.every((id) => UUID.test(id))) throw new TypeError('identifiant invalide');
};

const assertDelay = (delaySeconds: number): void => {
  if (!Number.isInteger(delaySeconds) || delaySeconds < 0 || delaySeconds > MAX_DELAY_SECONDS) {
    throw new RangeError('delaySeconds');
  }
};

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
  /**
   * Bail expiré sans ack ni échec capté (processus tué, gestionnaire muet) : à la 10e tentative l'événement
   * part dans la file des échecs, sinon la reprise est espacée comme après un échec capté.
   */
  async function sweepExpiredLeases(): Promise<void> {
    // Une page à la fois, tant qu'elle est pleine : un arriéré de plus de 1000 baux expirés est repris en entier.
    for (;;) {
      const { rows } = await pool.query<{ id: string; attempts: number }>(sweepStatement(table));
      if (rows.length === 0) return;
      const dead = rows.filter((r) => r.attempts >= MAX_ATTEMPTS).map((r) => r.id);
      const alive = rows.filter((r) => r.attempts < MAX_ATTEMPTS);
      if (dead.length > 0) {
        await pool.query(
          `update ${table} set failed_at = now(), last_error = $2, claimed_until = null
            where id = any($1::uuid[]) and failed_at is null and claimed_until < now()`,
          [dead, LEASE_EXPIRED],
        );
      }
      if (alive.length > 0) {
        await pool.query(
          `update ${table} o
              set available_at = now() + make_interval(secs => v.delay), claimed_until = null
             from unnest($1::uuid[], $2::int[]) as v(id, delay)
            where o.id = v.id and o.failed_at is null and o.claimed_until < now()`,
          [alive.map((r) => r.id), alive.map((r) => retryDelaySeconds(r.attempts))],
        );
      }
      if (rows.length < SWEEP_PAGE) return;
    }
  }

  /** Réclame jusqu'à `limit` événements ; `priorityOnly` : seulement les types prioritaires, sinon seulement les autres. */
  async function claimWhere(
    limit: number,
    leaseSeconds: number,
    filter: ClaimFilter | undefined,
    priorityOnly: boolean,
  ): Promise<OutboxRow[]> {
    const priority = filter?.priorityTypes ?? [];
    const params: unknown[] = [
      limit,
      leaseSeconds,
      filter?.types ?? null,
      filter?.excludeTypes ?? null,
      priority,
    ];
    if (!priorityOnly && filter?.excludeTypes !== undefined) {
      const kinds = await pool.query<{ type: string }>(kindsStatement(table), [
        filter.excludeTypes,
      ]);
      if (kinds.rows.length === 0) return [];
      params.push(kinds.rows.map((k) => k.type));
    }
    const { rows } = await pool.query<OutboxRow>(
      claimStatement(table, { priorityOnly, kinds: params.length > 5 }),
      params,
    );
    return rows.sort((a, b) => a.id.localeCompare(b.id));
  }

  return {
    async claim(limit, leaseSeconds, filter) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit');
      if (!Number.isInteger(leaseSeconds) || leaseSeconds < 1) throw new RangeError('leaseSeconds');
      const priority = filter?.priorityTypes ?? [];
      await sweepExpiredLeases();
      // Deux requêtes plutôt qu'un tri sur « type prioritaire d'abord » : ce tri lit tous les événements livrables
      // (un rattrapage en compte des dizaines de milliers). Les prioritaires passent par l'index (type, id), le reste
      // par l'ordre de la clé primaire, qui s'arrête au premier lot.
      const claimed: OutboxRow[] = [];
      if (priority.length > 0)
        claimed.push(...(await claimWhere(limit, leaseSeconds, filter, true)));
      if (claimed.length < limit) {
        claimed.push(...(await claimWhere(limit - claimed.length, leaseSeconds, filter, false)));
      }
      return claimed.map((r) => ({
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
      assertUuids(ids);
      await pool.query(`delete from ${table} where id = any($1::uuid[])`, [ids]);
    },
    async retryLater(id, delaySeconds) {
      assertUuids([id]);
      assertDelay(delaySeconds);
      await pool.query(
        `update ${table}
            set available_at = now() + make_interval(secs => $2), claimed_until = null
          where id = $1 and failed_at is null`,
        [id, delaySeconds],
      );
    },
    async bury(id, errorName) {
      assertUuids([id]);
      await pool.query(
        `update ${table} set failed_at = now(), last_error = $2, claimed_until = null where id = $1`,
        [id, errorName.slice(0, MAX_ERROR_NAME)],
      );
    },
    async listFailed(limit) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('limit');
      const { rows } = await pool.query<FailedRow>(
        `select id, tenant_id, type, attempts, failed_at, last_error
           from ${table} where failed_at is not null order by failed_at, id limit $1`,
        [limit],
      );
      return rows.map(toFailedEvent);
    },
    async findFailed(ids) {
      if (ids.length === 0) return [];
      assertUuids(ids);
      const { rows } = await pool.query<FailedRow>(
        `select id, tenant_id, type, attempts, failed_at, last_error
           from ${table} where id = any($1::uuid[]) and failed_at is not null order by failed_at, id`,
        [ids],
      );
      return rows.map(toFailedEvent);
    },
    async retryFailed(ids) {
      if (ids.length === 0) return 0;
      assertUuids(ids);
      const result = await pool.query(
        `update ${table}
            set attempts = 0, failed_at = null, last_error = null, claimed_until = null, available_at = now()
          where id = any($1::uuid[]) and failed_at is not null`,
        [ids],
      );
      return result.rowCount ?? 0;
    },
    async discardFailed(ids) {
      if (ids.length === 0) return 0;
      assertUuids(ids);
      const result = await pool.query(
        `delete from ${table} where id = any($1::uuid[]) and failed_at is not null`,
        [ids],
      );
      return result.rowCount ?? 0;
    },
    async countFailed() {
      const { rows } = await pool.query<{ n: number }>(
        `select count(*)::int as n from ${table} where failed_at is not null`,
      );
      return rows[0]?.n ?? 0;
    },
    close: () => pool.end(),
  };
}
