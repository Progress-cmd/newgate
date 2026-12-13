// admin office revoke : incident sur l'éditeur, jetons et verrous d'édition supprimés (D-86).
import { createHash, randomBytes } from 'node:crypto';
import { DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  modulePassword,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';

let mdb: ModuleTestDatabase;
let env: Record<string, string>;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
    ],
  });
  env = {
    NEWGATE_DATABASE_URL_DRIVE: mdb.env.db.urlFor('ng_drive', modulePassword('drive')),
    NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
  };
});

afterAll(async () => {
  await mdb.close();
});

/** Un tenant et une session d'édition : fichier, jeton et verrou. */
async function tenantWithSession(): Promise<string> {
  const tenant = newId();
  const [root, file, user, blob] = [newId(), newId(), newId(), newId()];
  const q = (sql: string, params: unknown[]) => mdb.env.superuser.query(sql, params);
  await q(
    `insert into tenancy.tenants (tenant_id, kind, name, plan_id) values ($1, 'organization', 'Acme', 'pro')`,
    [tenant],
  );
  await q(
    `insert into drive.nodes (tenant_id, node_id, root_id, kind, owner_id, name, name_key)
     values ($1, $2, $2, 'root', $3, '', '')`,
    [tenant, root, user],
  );
  await q(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values ($1, $2, 1, $3)`,
    [tenant, blob, createHash('sha256').digest()],
  );
  await q(
    `insert into drive.nodes
       (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes)
     values ($1, $2, 'file', $3, $4, $4, 'a.docx', 'a.docx', $5, 1)`,
    [tenant, file, user, root, blob],
  );
  await q(
    `insert into drive.edit_tokens (tenant_id, token_hash, user_id, node_id, can_write, expires_at)
     values ($1, $2, $3, $4, true, now() + interval '1 hour')`,
    [tenant, randomBytes(32), user, file],
  );
  await q(
    `insert into drive.edit_locks (tenant_id, node_id, lock_id, expires_at)
     values ($1, $2, 'v', now() + interval '1 hour')`,
    [tenant, file],
  );
  return tenant;
}

const left = async (tenant: string) =>
  Number(
    (
      await mdb.env.superuser.query<{ n: string }>(
        `select (select count(*) from drive.edit_tokens where tenant_id = $1)
              + (select count(*) from drive.edit_locks where tenant_id = $1) as n`,
        [tenant],
      )
    ).rows[0]?.n,
  );

async function revoke(...args: string[]) {
  const lines: string[] = [];
  const add = (line: string) => void lines.push(line);
  const code = await runAdmin(['office', 'revoke', ...args], env, { out: add, err: add });
  return { code, text: lines.join('\n') };
}

describe('admin office revoke', () => {
  it('cuts the sessions of one tenant, then of all', async () => {
    const [a, b] = [await tenantWithSession(), await tenantWithSession()];
    expect(await revoke('--tenant', a)).toMatchObject({
      code: 0,
      text: expect.stringMatching(/1 jeton.*1 verrou/) as string,
    });
    expect([await left(a), await left(b)]).toEqual([0, 2]);
    expect((await revoke()).code).toBe(0);
    expect(await left(b)).toBe(0);
  });

  it('fails, names the tenants left and says to run it again', async () => {
    const [a, b] = [await tenantWithSession(), await tenantWithSession()];
    // Les verrous de A ne se suppriment pas : sa révocation échoue en entier, celle de B passe.
    await mdb.env.superuser.query(
      `create function drive.stuck() returns trigger language plpgsql as
         $$ begin raise exception 'bloqué'; end $$`,
    );
    await mdb.env.superuser.query(
      `create trigger stuck before delete on drive.edit_locks for each row
         when (old.tenant_id = '${a}') execute function drive.stuck()`,
    );
    const { code, text } = await revoke();
    expect(code).toBe(1);
    expect(text).toContain(a);
    expect(text).not.toContain(b);
    expect(text).toMatch(/relancer/i);
    expect([await left(a), await left(b)]).toEqual([2, 0]);
    await mdb.env.superuser.query('drop trigger stuck on drive.edit_locks');
    expect((await revoke()).code).toBe(0);
    expect(await left(a)).toBe(0);
  });
});
