import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { moduleSchema } from './identifiers.ts';
import { databaseInvariantViolations } from './invariants.ts';
import { lintMigration, MigrationLintError } from './migration-lint.ts';
import { applyScanGrants } from './scan-grants.ts';

const { escapeIdentifier } = pg;
const MIGRATION_FILE = /^\d{4}_[a-z0-9_]+\.sql$/;
/** Verrou à deux clés (espace NewGate, module) : évite les collisions de hashtext entre modules. */
const LOCK = 'select pg_advisory_xact_lock(hashtext($1), hashtext($2))';

export class InvalidMigrationNameError extends Error {
  constructor(file: string) {
    super(
      `Fichier de migration mal nommé : ${file} (attendu NNNN_nom.sql, minuscules, chiffres et _)`,
    );
    this.name = 'InvalidMigrationNameError';
  }
}

/** Après exécution, l'état réel de la base enfreint une règle d'isolation : la migration est annulée. */
export class MigrationInvariantError extends Error {
  readonly file: string;
  readonly violations: readonly string[];

  constructor(file: string, violations: readonly string[]) {
    super(`La migration ${file} laisse la base dans un état refusé : ${violations.join(', ')}`);
    this.name = 'MigrationInvariantError';
    this.file = file;
    this.violations = violations;
  }
}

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
 * chacune dans sa transaction, avec newgate_owner, après contrôle de toutes par lintMigration.
 * Historique dans newgate_admin.migrations.
 */
export async function migrateModule(
  admin: pg.Pool,
  opts: { module: string; migrationsDir: string },
): Promise<{ applied: string[] }> {
  const schema = escapeIdentifier(moduleSchema(opts.module));
  const lockArgs = ['newgate:migrate', opts.module];
  const sqlFiles = readdirSync(opts.migrationsDir).filter((f) => f.endsWith('.sql'));
  // Un fichier mal nommé ignoré en silence = une modification de schéma jamais appliquée.
  const misnamed = sqlFiles.find((f) => !MIGRATION_FILE.test(f));
  if (misnamed !== undefined) throw new InvalidMigrationNameError(misnamed);
  // Tout est lu et contrôlé avant la première écriture : une migration refusée n'en laisse aucune à moitié.
  const files = sqlFiles.sort().map((name) => {
    const sql = readFileSync(join(opts.migrationsDir, name), 'utf8');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  });
  const issues = files.flatMap(({ name, sql }) =>
    lintMigration(sql).map((issue) => ({ file: name, ...issue })),
  );
  if (issues.length > 0) throw new MigrationLintError(issues);

  const client = await admin.connect();
  const applied: string[] = [];
  try {
    await inTransaction(client, async () => {
      await client.query(LOCK, lockArgs);
      const exists = await client.query('select 1 from pg_namespace where nspname = $1', [
        moduleSchema(opts.module),
      ]);
      if (exists.rowCount === 0) {
        throw new Error(
          `schema "${moduleSchema(opts.module)}" does not exist : provisionner le module d'abord`,
        );
      }
      // L'historique vit dans un schéma réservé à l'administration : aucun rôle de module n'y a accès.
      await client.query('create schema if not exists newgate_admin');
      await client.query('revoke all on schema newgate_admin from public');
      await client.query(
        `create table if not exists newgate_admin.migrations (
           module text not null,
           name text not null,
           checksum text not null,
           applied_at timestamptz not null default now(),
           primary key (module, name)
         )`,
      );
    });

    for (const { name: file, sql, checksum } of files) {
      const ran = await inTransaction(client, async () => {
        await client.query(LOCK, lockArgs);
        const done = await client.query<{ checksum: string }>(
          'select checksum from newgate_admin.migrations where module = $1 and name = $2',
          [opts.module, file],
        );
        const previous = done.rows[0];
        if (previous) {
          if (previous.checksum !== checksum) throw new MigrationChecksumError(file);
          return false;
        }
        await client.query(`set local search_path = ${schema}`);
        await client.query(sql);
        // Couvre aussi le SQL dynamique, que le contrôle statique ne voit pas.
        const violations = await databaseInvariantViolations(client);
        if (violations.length > 0) throw new MigrationInvariantError(file, violations);
        await client.query(
          'insert into newgate_admin.migrations (module, name, checksum) values ($1, $2, $3)',
          [opts.module, file, checksum],
        );
        return true;
      });
      if (ran) applied.push(file);
    }
    // Droits du rôle d'analyse (D-89), après toutes les migrations : une migration ne peut pas les accorder.
    // À chaque appel, pour qu'un rôle créé après coup les reçoive aussi.
    await inTransaction(client, async () => {
      await client.query(LOCK, lockArgs);
      await applyScanGrants(client, opts.module);
      const violations = await databaseInvariantViolations(client);
      if (violations.length > 0)
        throw new MigrationInvariantError("(droits d'analyse)", violations);
    });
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
