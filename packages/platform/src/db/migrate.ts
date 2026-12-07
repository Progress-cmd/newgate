import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { moduleRole, moduleSchema } from './identifiers.ts';

const { escapeIdentifier } = pg;
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;

export class MigrationChecksumError extends Error {
  constructor(file: string) {
    super(
      `La migration ${file} a été modifiée après son application : interdit, créer une nouvelle migration.`,
    );
    this.name = 'MigrationChecksumError';
  }
}

/**
 * Applique les migrations SQL d'un module (fichiers NNNN_nom.sql, par ordre de nom),
 * chacune dans sa transaction, avec le rôle d'administration. Historique dans <schéma>.__migrations.
 */
export async function migrateModule(
  admin: pg.Pool,
  opts: { module: string; migrationsDir: string },
): Promise<{ applied: string[] }> {
  const schema = escapeIdentifier(moduleSchema(opts.module));
  const role = escapeIdentifier(moduleRole(opts.module));
  const lockKey = `newgate:migrate:${opts.module}`;
  const files = readdirSync(opts.migrationsDir)
    .filter((f) => MIGRATION_FILE.test(f))
    .sort();

  const client = await admin.connect();
  const applied: string[] = [];
  try {
    await inTransaction(client, async () => {
      await client.query('select pg_advisory_xact_lock(hashtext($1))', [lockKey]);
      await client.query(
        `create table if not exists ${schema}.__migrations (
           name text primary key,
           checksum text not null,
           applied_at timestamptz not null default now()
         )`,
      );
      // L'historique n'appartient qu'à l'administration : le rôle du module ne peut pas le falsifier.
      await client.query(`revoke all on ${schema}.__migrations from ${role}`);
    });

    for (const file of files) {
      const sql = readFileSync(join(opts.migrationsDir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const ran = await inTransaction(client, async () => {
        await client.query('select pg_advisory_xact_lock(hashtext($1))', [lockKey]);
        const done = await client.query<{ checksum: string }>(
          `select checksum from ${schema}.__migrations where name = $1`,
          [file],
        );
        const previous = done.rows[0];
        if (previous) {
          if (previous.checksum !== checksum) throw new MigrationChecksumError(file);
          return false;
        }
        await client.query(`set local search_path = ${schema}`);
        await client.query(sql);
        await client.query(`insert into ${schema}.__migrations (name, checksum) values ($1, $2)`, [
          file,
          checksum,
        ]);
        return true;
      });
      if (ran) applied.push(file);
    }
    return { applied };
  } finally {
    client.release();
  }
}

/** Exécute fn dans une transaction : commit si succès, rollback (et relance) sinon. */
async function inTransaction<R>(client: pg.PoolClient, fn: () => Promise<R>): Promise<R> {
  await client.query('begin');
  try {
    const result = await fn();
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  }
}
