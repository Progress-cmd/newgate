import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '../ids.ts';
import {
  modulePassword,
  relayPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '../testing.ts';
import { MigrationInvariantError, migrateModule } from './migrate.ts';
import { InvalidEventTypeError, publishEvent, type OutboxRelay } from './outbox.ts';
import { tenantIsolationSql } from './rls.ts';
import { parseTenantId } from './tenant.ts';

const fixtures = join(import.meta.dirname, '__fixtures__', 'migrations-ok');
const A = parseTenantId(newId());
const B = parseTenantId(newId());
let mdb: ModuleTestDatabase;
let relay: OutboxRelay;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'ob_a', migrationsDir: fixtures },
      { module: 'ob_b', migrationsDir: fixtures },
    ],
  });
  relay = mdb.openRelay('ob_a');
});

afterAll(async () => {
  await mdb.close();
});

async function count(table: string): Promise<number> {
  const { rows } = await mdb.env.superuser.query<{ n: number }>(
    `select count(*)::int as n from ${table}`,
  );
  return rows[0]?.n ?? -1;
}

async function clear(): Promise<void> {
  await mdb.env.superuser.query('truncate ob_a.items, ob_a.outbox');
}

async function asRole<R>(
  role: string,
  password: string,
  fn: (c: pg.Client) => Promise<R>,
): Promise<R> {
  const client = new pg.Client({ connectionString: mdb.env.db.urlFor(role, password) });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

function publish(tenant: typeof A, type = 'ob_a.item.created'): Promise<void> {
  return mdb
    .open('ob_a')
    .withTenant(tenant, (tx) => publishEvent(tx, 'ob_a', { type, payload: { n: 1 } }));
}

describe('outbox', () => {
  it('publishes an event in the caller transaction', async () => {
    await clear();
    const db = mdb.open('ob_a');
    const write = (fail: boolean) =>
      db.withTenant(A, async (tx) => {
        await tx.execute(sql`insert into ob_a.items (id, label) values (1, 'x')`);
        await publishEvent(tx, 'ob_a', { type: 'ob_a.item.created', payload: { id: 1 } });
        if (fail) throw new Error('boom');
      });
    await expect(write(true)).rejects.toThrow('boom');
    expect([await count('ob_a.items'), await count('ob_a.outbox')]).toEqual([0, 0]);
    await write(false);
    expect([await count('ob_a.items'), await count('ob_a.outbox')]).toEqual([1, 1]);
  });

  it('stamps the session tenant, not a caller-chosen one', async () => {
    await clear();
    await expect(
      mdb
        .open('ob_a')
        .withTenant(A, (tx) =>
          tx.execute(
            sql`insert into ob_a.outbox (tenant_id, type, payload) values (${B}, 'ob_a.item.created', '{}')`,
          ),
        ),
    ).rejects.toMatchObject({ sqlState: '42501' });
    expect(await count('ob_a.outbox')).toBe(0);
  });

  it('module role can only insert into its outbox', async () => {
    for (const statement of [
      'select * from ob_a.outbox',
      'update ob_a.outbox set attempts = 0',
      'delete from ob_a.outbox',
    ]) {
      await expect(
        asRole('ng_ob_a', modulePassword('ob_a'), (c) => c.query(statement)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('relay claims events of every tenant once', async () => {
    await clear();
    await publish(A);
    await publish(A);
    await publish(B);
    const claimed = await relay.claim(10, 30);
    expect(claimed.map((e) => e.tenantId).sort()).toEqual([A, A, B].sort());
    expect(claimed[0]).toMatchObject({ type: 'ob_a.item.created', payload: { n: 1 }, attempts: 1 });
    expect(typeof claimed[0]?.createdAt).toBe('string');
    expect(await relay.claim(10, 30)).toEqual([]);
    await relay.ack(claimed.map((e) => e.id));
    expect(await count('ob_a.outbox')).toBe(0);
  });

  it('relay reclaims expired leases', async () => {
    await clear();
    await publish(A);
    expect(await relay.claim(10, 1)).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 1100));
    const again = await relay.claim(10, 30);
    expect(again.map((e) => e.attempts)).toEqual([2]);
    await relay.ack(again.map((e) => e.id));
  });

  it('relay cannot read anything else', async () => {
    for (const statement of [
      'select * from ob_a.items',
      'select * from ob_b.outbox',
      'select * from newgate_admin.migrations',
    ]) {
      await expect(
        asRole('ngr_ob_a', relayPassword('ob_a'), (c) => c.query(statement)),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('rejects an invalid event type', async () => {
    await expect(publish(A, 'ob_b.item.created')).rejects.toThrow(InvalidEventTypeError);
    await expect(publish(A, 'ob_a.created')).rejects.toThrow(InvalidEventTypeError);
  });

  it('invariants refuse an outbox_relay policy anywhere else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ng-ob-'));
    try {
      writeFileSync(
        join(dir, '0001_init.sql'),
        `create table items (id int primary key, label text);
         create table t2 (tenant_id uuid not null);
         ${tenantIsolationSql('ob_c.t2')}
         create policy outbox_relay on t2 for all to ngr_ob_c using (true) with check (true);`,
      );
      const { provisionModule } = await import('./provision.ts');
      await provisionModule(mdb.env.owner, {
        module: 'ob_c',
        password: modulePassword('ob_c'),
        relayPassword: relayPassword('ob_c'),
      });
      const error: unknown = await migrateModule(mdb.env.owner, {
        module: 'ob_c',
        migrationsDir: dir,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MigrationInvariantError);
      expect((error as MigrationInvariantError).violations).toEqual([
        'permissive-policy: ob_c.t2.outbox_relay',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
