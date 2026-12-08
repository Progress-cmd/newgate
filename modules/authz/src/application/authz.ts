import {
  type ModuleDatabase,
  parseTenantId,
  publishEvent,
  type TenantDb,
  type TenantId,
} from '@newgate/platform';
import { type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  impliedBy,
  MAX_DEPTH,
  type ObjectRef,
  objectRefSchema,
  type Permission,
  permissionSchema,
  type RelationTuple,
  relationTupleSchema,
  type SubjectRef,
  subjectRefSchema,
} from '../domain/model.ts';

export const AUTHZ_MODULE = 'authz';

/** La relation `parent` demandée créerait un cycle (un dossier dans son propre descendant). */
export class RelationCycleError extends Error {
  constructor() {
    super('Relation parent refusée : elle créerait un cycle');
    this.name = 'RelationCycleError';
  }
}

export interface AuthzApi {
  writeRelations(tenantId: TenantId, tuples: RelationTuple[]): Promise<void>;
  deleteRelations(tenantId: TenantId, tuples: RelationTuple[]): Promise<void>;
  check(
    tenantId: TenantId,
    q: { subject: SubjectRef; permission: Permission; object: ObjectRef },
  ): Promise<boolean>;
  /**
   * Vrai si l'un des objets (au plus 64) donne la permission au sujet. Sert aux arborescences tenues
   * par leur module (drive, D-43) : le module fournit la chaîne des ancêtres, authz les attributions.
   */
  checkAny(
    tenantId: TenantId,
    q: { subject: SubjectRef; permission: Permission; objects: ObjectRef[] },
  ): Promise<boolean>;
  listObjects(
    tenantId: TenantId,
    q: { subject: SubjectRef; permission: Permission; objectType: string; limit: number },
  ): Promise<string[]>;
}

const tuplesSchema = z.array(relationTupleSchema).min(1).max(1000);
const checkSchema = z
  .object({ subject: subjectRefSchema, permission: permissionSchema, object: objectRefSchema })
  .strict();
const checkAnySchema = z
  .object({
    subject: subjectRefSchema,
    permission: permissionSchema,
    objects: z.array(objectRefSchema).min(1).max(64),
  })
  .strict();
const listSchema = z
  .object({
    subject: subjectRefSchema,
    permission: permissionSchema,
    objectType: objectRefSchema.shape.type,
    limit: z.number().int().min(1).max(1000),
  })
  .strict();

const relationList = (permission: Permission): SQL =>
  sql.join(
    impliedBy(permission).map((r) => sql`${r}`),
    sql`, `,
  );

/**
 * Ensembles de sujets auxquels appartient le sujet : lui-même, puis les groupes qui le contiennent
 * (directement ou par imbrication), sur au plus MAX_DEPTH niveaux. Termine même en cas de cycle.
 */
const subjectsCte = (s: SubjectRef): SQL => sql`
  subjects(type, id, rel, depth) as (
    select ${s.type}::text, ${s.id}::uuid, ${s.relation ?? ''}::text, 1
    union
    select 'group', r.object_id, 'member', s.depth + 1
      from subjects s
      join authz.relations r
        on r.relation = 'member' and r.object_type = 'group'
       and r.subject_type = s.type and r.subject_id = s.id and r.subject_relation = s.rel
     where s.depth < ${MAX_DEPTH}
  )`;

export function createAuthzModule(deps: { db: ModuleDatabase }): AuthzApi {
  const { db } = deps;

  /** Vrai si `ancestor` est `object` lui-même ou l'un de ses ancêtres par `parent` (sans limite). */
  async function isAncestorOrSelf(tx: TenantDb, ancestor: ObjectRef, object: ObjectRef) {
    const result = await tx.execute<{ found: boolean }>(sql`
      with recursive ancestors(type, id) as (
        select ${object.type}::text, ${object.id}::uuid
        union
        select r.subject_type, r.subject_id
          from ancestors a
          join authz.relations r
            on r.relation = 'parent' and r.object_type = a.type and r.object_id = a.id
      )
      select exists (
        select 1 from ancestors where type = ${ancestor.type} and id = ${ancestor.id}::uuid
      ) as found`);
    return result.rows[0]?.found === true;
  }

  /** Le sujet a-t-il la permission sur l'un des objets, ou sur l'un de leurs parents (D-33) ? */
  async function allowed(
    tenantId: TenantId,
    subject: SubjectRef,
    permission: Permission,
    objects: ObjectRef[],
  ): Promise<boolean> {
    const id = parseTenantId(tenantId);
    const anchor = sql.join(
      objects.map((o) => sql`select ${o.type}::text, ${o.id}::uuid, 1`),
      sql` union `,
    );
    const result = await db.withTenant(id, (tx) =>
      tx.execute<{ allowed: boolean }>(sql`
        with recursive ${subjectsCte(subject)},
        ancestors(type, id, depth) as (
          ${anchor}
          union
          select r.subject_type, r.subject_id, a.depth + 1
            from ancestors a
            join authz.relations r
              on r.relation = 'parent' and r.object_type = a.type and r.object_id = a.id
           where a.depth < ${MAX_DEPTH}
        )
        select exists (
          select 1
            from authz.relations r
            join ancestors a on r.object_type = a.type and r.object_id = a.id
            join subjects s
              on r.subject_type = s.type and r.subject_id = s.id and r.subject_relation = s.rel
           where r.relation in (${relationList(permission)})
        ) as allowed`),
    );
    return result.rows[0]?.allowed === true;
  }

  return {
    async writeRelations(tenantId, tuples) {
      const id = parseTenantId(tenantId);
      const list = tuplesSchema.parse(tuples);
      await db.withTenant(id, async (tx) => {
        // Sérialise les écritures d'un tenant : deux parents croisés simultanés ne forment pas de cycle.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext('authz.relations'), hashtext(${id}))`,
        );
        for (const t of list) {
          if (t.relation === 'parent') {
            const parent = { type: t.subject.type, id: t.subject.id };
            if (await isAncestorOrSelf(tx, t.object, parent)) throw new RelationCycleError();
          }
          await tx.execute(sql`
            insert into authz.relations
              (tenant_id, object_type, object_id, relation, subject_type, subject_id, subject_relation)
            values (${id}, ${t.object.type}, ${t.object.id}, ${t.relation},
                    ${t.subject.type}, ${t.subject.id}, ${t.subject.relation ?? ''})
            on conflict do nothing`);
        }
        await publishEvent(tx, AUTHZ_MODULE, {
          type: 'authz.relations.changed',
          payload: { count: list.length },
        });
      });
    },

    async deleteRelations(tenantId, tuples) {
      const id = parseTenantId(tenantId);
      const list = tuplesSchema.parse(tuples);
      await db.withTenant(id, async (tx) => {
        for (const t of list) {
          await tx.execute(sql`
            delete from authz.relations
             where object_type = ${t.object.type} and object_id = ${t.object.id}
               and relation = ${t.relation}
               and subject_type = ${t.subject.type} and subject_id = ${t.subject.id}
               and subject_relation = ${t.subject.relation ?? ''}`);
        }
        await publishEvent(tx, AUTHZ_MODULE, {
          type: 'authz.relations.changed',
          payload: { count: list.length },
        });
      });
    },

    async check(tenantId, q) {
      const { subject, permission, object } = checkSchema.parse(q);
      return allowed(tenantId, subject, permission, [object]);
    },

    async checkAny(tenantId, q) {
      const { subject, permission, objects } = checkAnySchema.parse(q);
      return allowed(tenantId, subject, permission, objects);
    },

    async listObjects(tenantId, q) {
      const id = parseTenantId(tenantId);
      const { subject, permission, objectType, limit } = listSchema.parse(q);
      const result = await db.withTenant(id, (tx) =>
        tx.execute<{ id: string }>(sql`
          with recursive ${subjectsCte(subject)},
          granted(type, id, depth) as (
            select distinct r.object_type, r.object_id, 1
              from authz.relations r
              join subjects s
                on r.subject_type = s.type and r.subject_id = s.id and r.subject_relation = s.rel
             where r.relation in (${relationList(permission)})
            union
            select r.object_type, r.object_id, g.depth + 1
              from granted g
              join authz.relations r
                on r.relation = 'parent' and r.subject_type = g.type and r.subject_id = g.id
               and r.subject_relation = ''
             where g.depth < ${MAX_DEPTH}
          )
          select distinct id from granted where type = ${objectType} order by id limit ${limit}`),
      );
      return result.rows.map((r) => r.id);
    },
  };
}
