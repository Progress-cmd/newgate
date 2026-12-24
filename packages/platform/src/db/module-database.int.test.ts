import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { type AddressInfo, connect, createServer, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrateModule } from './migrate.ts';
import {
  createModuleDatabase,
  DatabaseQueryError,
  type ModuleDatabase,
  TransactionClosedError,
} from './module-database.ts';
import { provisionModule } from './provision.ts';
import { startBootstrappedPostgres, type BootstrappedPostgres } from '../testing.ts';
import { tenantIsolationSql } from './rls.ts';
import { InvalidTenantIdError, parseTenantId, type TenantId } from './tenant.ts';

const PASSWORD = 'dev-pw-alpha-0123456789';
let env: BootstrappedPostgres;
/** Superutilisateur : inspection uniquement (contourne la RLS). */
let admin: pg.Pool;
let migrations: string;
const A = parseTenantId(randomUUID());
const B = parseTenantId(randomUUID());

beforeAll(async () => {
  env = await startBootstrappedPostgres();
  admin = env.superuser;
  migrations = mkdtempSync(join(tmpdir(), 'ng-rls-'));
  writeFileSync(
    join(migrations, '0001_notes.sql'),
    `create table notes (
       id uuid primary key default uuidv7(),
       tenant_id uuid not null,
       body text not null
     );
     ${tenantIsolationSql('alpha.notes')}`,
  );
  await provisionModule(env.owner, {
    module: 'alpha',
    password: PASSWORD,
    relayPassword: 'dev-relay-alpha-0123456789',
  });
  await migrateModule(env.owner, { module: 'alpha', migrationsDir: migrations });
});

afterAll(async () => {
  await env.close();
  rmSync(migrations, { recursive: true, force: true });
});

function open(poolSize?: number): ModuleDatabase {
  return createModuleDatabase({
    module: 'alpha',
    connectionString: env.db.urlFor('ng_alpha', PASSWORD),
    ...(poolSize === undefined ? {} : { poolSize }),
  });
}

async function insertNote(m: ModuleDatabase, tenant: TenantId, body: string): Promise<void> {
  await m.withTenant(tenant, (tx) =>
    tx.execute(sql`insert into alpha.notes (tenant_id, body) values (${tenant}, ${body})`),
  );
}

async function bodies(m: ModuleDatabase, tenant: TenantId): Promise<string[]> {
  const res = await m.withTenant(tenant, (tx) =>
    tx.execute<{ body: string }>(sql`select body from alpha.notes order by body`),
  );
  return res.rows.map((r) => r.body);
}

async function truncate(): Promise<void> {
  await admin.query('truncate alpha.notes');
}

describe('createModuleDatabase.withTenant', () => {
  it('sees only its own tenant rows', async () => {
    await truncate();
    const m = open();
    try {
      await insertNote(m, A, 'a-note');
      await insertNote(m, B, 'b-note');
      expect(await bodies(m, A)).toEqual(['a-note']);
      expect(await bodies(m, B)).toEqual(['b-note']);
    } finally {
      await m.close();
    }
  });

  it('rejects writes for another tenant', async () => {
    const m = open();
    try {
      const error: unknown = await m
        .withTenant(A, (tx) =>
          tx.execute(sql`insert into alpha.notes (tenant_id, body) values (${B}, 'intrusion')`),
        )
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(DatabaseQueryError);
      expect((error as DatabaseQueryError).sqlState).toBe('42501'); // violation de politique RLS
    } finally {
      await m.close();
    }
  });

  it('reused connection does not leak tenant', async () => {
    await truncate();
    const m = open(1);
    try {
      await insertNote(m, A, 'a-only');
      expect(await bodies(m, B)).toEqual([]);
    } finally {
      await m.close();
    }
    const client = new pg.Client({ connectionString: env.db.urlFor('ng_alpha', PASSWORD) });
    await client.connect();
    try {
      await client.query(`set app.tenant_id = ''`);
      const { rows } = await client.query<{ n: string }>('select count(*) as n from alpha.notes');
      expect(rows).toEqual([{ n: '0' }]);
    } finally {
      await client.end();
    }
  });

  it('rolls back on error', async () => {
    await truncate();
    const m = open(1);
    try {
      await expect(
        m.withTenant(A, async (tx) => {
          await tx.execute(sql`insert into alpha.notes (tenant_id, body) values (${A}, 'lost')`);
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      expect(await bodies(m, A)).toEqual([]);
    } finally {
      await m.close();
    }
  });

  it('keeps tenants isolated under concurrency', async () => {
    await truncate();
    const m = open();
    try {
      const reads = await Promise.all(
        Array.from({ length: 20 }, (_, i) => {
          const tenant = i % 2 === 0 ? A : B;
          return m.withTenant(tenant, async (tx) => {
            await tx.execute(
              sql`insert into alpha.notes (tenant_id, body) values (${tenant}, ${`n${String(i)}`})`,
            );
            const res = await tx.execute<{ tenant_id: string }>(
              sql`select tenant_id from alpha.notes`,
            );
            return { tenant, seen: res.rows.map((r) => r.tenant_id) };
          });
        }),
      );
      for (const { tenant, seen } of reads) {
        expect(seen.length).toBeGreaterThan(0);
        expect(new Set(seen)).toEqual(new Set([tenant]));
      }
    } finally {
      await m.close();
    }
  });

  it('rejects invalid tenant id at runtime', async () => {
    const m = open();
    try {
      await expect(
        m.withTenant('nope' as TenantId, (tx) => tx.execute(sql`select 1`)),
      ).rejects.toThrow(InvalidTenantIdError);
    } finally {
      await m.close();
    }
  });

  it('cannot switch tenant through an injected set_config', async () => {
    await truncate();
    const m = open();
    try {
      await insertNote(m, B, 'b-secret');
      const error: unknown = await m
        .withTenant(A, async (tx) => {
          await tx.execute(
            sql`select 1 where false or set_config('app.tenant_id', ${B}, true) is null`,
          );
          return tx.execute(sql`select body from alpha.notes`);
        })
        .then(
          (res) => res.rows,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(DatabaseQueryError);
      expect((error as DatabaseQueryError).sqlState).toBe('42501'); // permission denied
    } finally {
      await m.close();
    }
  });

  it('rejects multi-statement queries even without parameters', async () => {
    const m = open();
    try {
      const error: unknown = await m
        .withTenant(A, (tx) => tx.execute(sql.raw(`select 1; set local app.tenant_id = '${B}'`)))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(DatabaseQueryError);
      expect((error as DatabaseQueryError).sqlState).toBe('42601'); // requêtes multiples refusées
    } finally {
      await m.close();
    }
  });

  it('refuses a transaction handle used after withTenant returned', async () => {
    await truncate();
    const m = open(1);
    try {
      await insertNote(m, B, 'b-secret');
      let leaked: Parameters<Parameters<ModuleDatabase['withTenant']>[1]>[0] | undefined;
      await m.withTenant(A, (tx) => {
        leaked = tx;
        return Promise.resolve();
      });
      const pending = m.withTenant(B, () => new Promise((r) => setTimeout(r, 50)));
      const error: unknown = await leaked?.execute(sql`select body from alpha.notes`).then(
        () => undefined,
        (e: unknown) => e,
      );
      expect((error as Error | undefined)?.cause).toBeInstanceOf(TransactionClosedError);
      await pending;
    } finally {
      await m.close();
    }
  });

  it('rolls back nested transactions together with the outer one', async () => {
    await truncate();
    const m = open();
    try {
      await expect(
        m.withTenant(A, async (tx) => {
          await tx.execute(sql`insert into alpha.notes (tenant_id, body) values (${A}, 'outer')`);
          await tx.transaction(async (inner) => {
            await inner.execute(
              sql`insert into alpha.notes (tenant_id, body) values (${A}, 'inner')`,
            );
          });
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      const { rows } = await admin.query<{ n: number }>(
        'select count(*)::int as n from alpha.notes',
      );
      expect(rows).toEqual([{ n: 0 }]);
    } finally {
      await m.close();
    }
  });

  it('never exposes bound values in database errors', async () => {
    const m = open();
    try {
      const secret = 's3cr3t-token-value';
      const error: unknown = await m
        .withTenant(A, (tx) => tx.execute(sql`select ${secret}::int`))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(DatabaseQueryError);
      expect((error as DatabaseQueryError).sqlState).toBe('22P02');
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(secret);
      expect(String((error as Error).stack)).not.toContain(secret);
      expect((error as Error).cause).toBeUndefined();
    } finally {
      await m.close();
    }
  });

  it('survives a terminated idle connection', async () => {
    const m = open(1);
    try {
      await insertNote(m, A, 'before');
      await admin.query(
        `select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'newgate:alpha'`,
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(await bodies(m, A)).toContain('before');
    } finally {
      await m.close();
    }
  });
});

describe('createModuleDatabase: queries that never end', () => {
  const url = () => env.db.urlFor('ng_alpha', PASSWORD);

  it('stops a query that takes too long, and gives its connection back', async () => {
    const m = createModuleDatabase({
      module: 'alpha',
      connectionString: url(),
      poolSize: 1,
      queryTimeoutMillis: 300,
    });
    try {
      const started = Date.now();
      const error: unknown = await m
        .withTenant(A, (tx) => tx.execute(sql`select pg_sleep(20)`))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DatabaseQueryError);
      expect((error as DatabaseQueryError).sqlState).toBe('57014');
      expect(Date.now() - started).toBeLessThan(3000);
      await insertNote(m, A, 'after a slow query');
    } finally {
      await m.close();
    }
  });

  it('gives up on a server that stops answering, without waiting again to roll back', async () => {
    // Relais vers la base, qui se tait au milieu d'une transaction.
    let silent = false;
    const sockets = new Set<Socket>();
    const target = new URL(url());
    const relay = createServer((client) => {
      const server = connect(Number(target.port), target.hostname);
      for (const [from, to] of [
        [client, server],
        [server, client],
      ] as const) {
        sockets.add(from);
        from.on('data', (data) => {
          if (!silent) to.write(data);
        });
        from.on('error', () => to.destroy());
        from.on('close', () => to.destroy());
      }
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
    const through = new URL(target);
    through.hostname = '127.0.0.1';
    through.port = String((relay.address() as AddressInfo).port);
    const m = createModuleDatabase({
      module: 'alpha',
      connectionString: through.href,
      poolSize: 1,
      queryTimeoutMillis: 1000,
    });
    try {
      const started = Date.now();
      await expect(
        m.withTenant(A, async (tx) => {
          silent = true;
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toBeInstanceOf(DatabaseQueryError);
      expect(Date.now() - started).toBeLessThan(1900);
      silent = false;
      await insertNote(m, A, 'after a silence');
    } finally {
      for (const socket of sockets) socket.destroy();
      relay.close();
      await m.close();
    }
  });
});

describe('createModuleDatabase.ping', () => {
  it('ping resolves on a live database', async () => {
    const m = open(1);
    try {
      await expect(m.ping()).resolves.toBeUndefined();
    } finally {
      await m.close();
    }
  });

  it('ping rejects once closed', async () => {
    const m = open(1);
    await m.close();
    await expect(m.ping()).rejects.toThrow();
  });

  it('ping fails fast on a server that never answers', async () => {
    const silent = createServer(() => {
      /* accepte la connexion, ne répond jamais */
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const { port } = silent.address() as AddressInfo;
    const m = createModuleDatabase({
      module: 'alpha',
      connectionString: `postgres://ng_alpha:x@127.0.0.1:${String(port)}/newgate`,
      connectionTimeoutMillis: 300,
    });
    const started = Date.now();
    try {
      await expect(m.ping()).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await m.close();
      silent.close();
    }
  });
});
