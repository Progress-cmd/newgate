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
  scanPassword,
  startModuleTestDatabase,
  type ModuleTestDatabase,
} from '../testing.ts';
import { MigrationInvariantError, migrateModule } from './migrate.ts';
import {
  InvalidEventTypeError,
  LEASE_EXPIRED,
  claimStatement,
  kindsStatement,
  MAX_ATTEMPTS,
  publishEvent,
  sweepStatement,
  type OutboxRelay,
} from './outbox.ts';
import { provisionModule } from './provision.ts';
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

function publish(
  tenant: typeof A,
  type = 'ob_a.item.created',
  delaySeconds?: number,
): Promise<void> {
  return mdb.open('ob_a').withTenant(tenant, (tx) =>
    publishEvent(tx, 'ob_a', {
      type,
      payload: { n: 1 },
      ...(delaySeconds === undefined ? {} : { delaySeconds }),
    }),
  );
}

interface Row {
  id: string;
  attempts: number;
  failed_at: Date | null;
  last_error: string | null;
  claimed_until: Date | null;
  secs_until_available: number;
}

async function rows(): Promise<Row[]> {
  const { rows: found } = await mdb.env.superuser.query<Row>(
    `select id, attempts, failed_at, last_error, claimed_until,
            extract(epoch from (available_at - now()))::float8 as secs_until_available
       from ob_a.outbox order by id`,
  );
  return found;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
      'update ob_a.outbox set failed_at = now()',
      'select failed_at from ob_a.outbox',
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
    // Bail expiré : la reprise est espacée (D-91) ; on avance l'échéance.
    expect(await relay.claim(10, 30)).toEqual([]);
    await mdb.env.superuser.query('update ob_a.outbox set available_at = now()');
    const again = await relay.claim(10, 30);
    expect(again.map((e) => e.attempts)).toEqual([2]);
    await relay.ack(again.map((e) => e.id));
  });

  it('sweeps every expired lease, even past one page of 1000', async () => {
    await clear();
    await mdb.env.superuser.query(
      `insert into ob_a.outbox (tenant_id, type, payload, attempts, claimed_until)
       select $1, 'ob_a.item.created', '{}', 1, now() - interval '1 minute' from generate_series(1, 2500)`,
      [A],
    );
    await relay.claim(1, 30);
    const { rows } = await mdb.env.superuser.query<{ n: number }>(
      `select count(*)::int as n from ob_a.outbox where failed_at is null and claimed_until < now()`,
    );
    expect(rows[0]?.n).toBe(0);
    await clear();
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
      await provisionModule(mdb.env.owner, {
        module: 'ob_c',
        password: modulePassword('ob_c'),
        relayPassword: relayPassword('ob_c'),
        scanPassword: scanPassword('ob_c'),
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

/** Lignes lues par les parcours de table et d'index d'un plan : la mesure ne dépend pas de l'horloge. */
function rowsRead(plan: unknown): number {
  const node = plan as {
    'Node Type'?: string;
    'Actual Rows'?: number;
    'Rows Removed by Filter'?: number;
    Plans?: unknown[];
  };
  const own = /Scan/.test(node['Node Type'] ?? '')
    ? (node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)
    : 0;
  return own + (node.Plans ?? []).reduce<number>((sum, child) => sum + rowsRead(child), 0);
}

/** Exécute le plan (EXPLAIN ANALYZE) puis annule : un UPDATE ne laisse rien. */
async function explainRowsRead(statement: string, params: unknown[]): Promise<number> {
  const client = await mdb.env.superuser.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ 'QUERY PLAN': { Plan: unknown }[] }>(
      `explain (analyze, format json) ${statement}`,
      params,
    );
    return rowsRead(rows[0]?.['QUERY PLAN'][0]?.Plan);
  } finally {
    await client.query('rollback');
    client.release();
  }
}

describe("outbox : gros arriéré de rattrapage (point d'attention 4)", () => {
  const RESCAN = 'ob_a.item.rescanned';
  const STORED = 'ob_a.item.scanned';

  it("la voie par défaut ne parcourt pas les rescans en tête d'id, la voie d'analyse non plus", async () => {
    await clear();
    await mdb.env.superuser.query(
      `insert into ob_a.outbox (tenant_id, type, payload)
       select $1, '${RESCAN}', '{}' from generate_series(1, 50000)`,
      [A],
    );
    await publish(A, 'ob_a.item.created');
    await publish(A, 'ob_a.item.created');
    await mdb.env.superuser.query('analyze ob_a.outbox');
    const params = (excl: string[] | null, types: string[] | null, prio: string[]) => [
      10,
      30,
      types,
      excl,
      prio,
    ];
    const kinds = await explainRowsRead(kindsStatement('ob_a.outbox'), [[RESCAN, STORED]]);
    const lane = await explainRowsRead(
      claimStatement('ob_a.outbox', { priorityOnly: false, kinds: true }),
      [...params([RESCAN, STORED], null, []), ['ob_a.item.created']],
    );
    const scan = await explainRowsRead(
      claimStatement('ob_a.outbox', { priorityOnly: false, kinds: false }),
      params(null, [STORED, RESCAN], [STORED]),
    );
    const priority = await explainRowsRead(
      claimStatement('ob_a.outbox', { priorityOnly: true, kinds: false }),
      params(null, [STORED, RESCAN], [STORED]),
    );
    expect(
      Math.max(kinds, lane, scan, priority),
      JSON.stringify({ kinds, lane, scan, priority }),
    ).toBeLessThan(1000);
    // La requête réelle de la voie par défaut rend les événements ordinaires.
    const claimed = await relay.claim(10, 30, { excludeTypes: [RESCAN, STORED] });
    expect(claimed.map((e) => e.type)).toEqual(['ob_a.item.created', 'ob_a.item.created']);
    await clear();
  });

  it("le balayage des baux expirés passe par un index, pas par tout l'arriéré", async () => {
    await clear();
    await mdb.env.superuser.query(
      `insert into ob_a.outbox (tenant_id, type, payload) select $1, '${RESCAN}', '{}' from generate_series(1, 50000)`,
      [A],
    );
    await mdb.env.superuser.query(
      `insert into ob_a.outbox (tenant_id, type, payload, attempts, claimed_until)
       select $1, '${STORED}', '{}', 1, now() - interval '1 minute' from generate_series(1, 3)`,
      [A],
    );
    await mdb.env.superuser.query('analyze ob_a.outbox');
    expect(await explainRowsRead(sweepStatement('ob_a.outbox'), [])).toBeLessThan(1000);
    const { rows } = await mdb.env.superuser.query<{ def: string }>(
      `select pg_get_indexdef(indexrelid) as def from pg_index where indrelid = 'ob_a.outbox'::regclass`,
    );
    expect(rows.some((r) => /\(claimed_until\)/.test(r.def) && /WHERE/.test(r.def))).toBe(true);
    await clear();
  });
});

describe('outbox : événements différés, reprise espacée, file des échecs (D-91)', () => {
  it('a delayed event is not claimed before its time, then is', async () => {
    await clear();
    await publish(A, 'ob_a.item.created', 1);
    expect((await rows())[0]?.secs_until_available).toBeGreaterThan(0);
    expect(await relay.claim(10, 30)).toEqual([]);
    await sleep(1100);
    const claimed = await relay.claim(10, 30);
    expect(claimed).toHaveLength(1);
    await relay.ack(claimed.map((e) => e.id));
  });

  it('rejects an invalid delay', async () => {
    for (const bad of [-1, 1.5, Number.NaN, 366 * 86_400]) {
      await expect(publish(A, 'ob_a.item.created', bad)).rejects.toThrow(RangeError);
    }
    expect(await count('ob_a.outbox')).toBe(0);
  });

  it('retryLater puts the event back after the delay, without losing its attempts', async () => {
    await clear();
    await publish(A);
    const [first] = await relay.claim(10, 30);
    expect(first?.attempts).toBe(1);
    await relay.retryLater(first?.id ?? '', 3600);
    const [row] = await rows();
    expect(row?.claimed_until).toBeNull();
    expect(row?.secs_until_available).toBeGreaterThan(3500);
    expect(await relay.claim(10, 30)).toEqual([]);
    await mdb.env.superuser.query('update ob_a.outbox set available_at = now()');
    const again = await relay.claim(10, 30);
    expect(again.map((e) => e.attempts)).toEqual([2]);
    await relay.ack(again.map((e) => e.id));
  });

  it('bury sends the event to the failed queue: never claimed again', async () => {
    await clear();
    await publish(A);
    const [event] = await relay.claim(10, 1);
    await relay.bury(event?.id ?? '', 'TypeError');
    await sleep(1100);
    expect(await relay.claim(10, 30)).toEqual([]);
    const [row] = await rows();
    expect(row).toMatchObject({ last_error: 'TypeError', claimed_until: null });
    expect(row?.failed_at).toBeInstanceOf(Date);
    await relay.discardFailed([event?.id ?? '']);
  });

  it('bury keeps only 128 characters of the error name', async () => {
    await clear();
    await publish(A);
    const [event] = await relay.claim(10, 30);
    await relay.bury(event?.id ?? '', 'E'.repeat(300));
    expect((await rows())[0]?.last_error).toBe('E'.repeat(128));
    await relay.discardFailed([event?.id ?? '']);
  });

  it('the database refuses an error name longer than 128 characters', async () => {
    await clear();
    await publish(A);
    await expect(
      mdb.env.superuser.query(`update ob_a.outbox set last_error = repeat('x', 129)`),
    ).rejects.toThrow(/check/);
  });

  it('listFailed, retryFailed, discardFailed and countFailed cover every tenant', async () => {
    await clear();
    await publish(A);
    await publish(B);
    await publish(B, 'ob_a.item.updated');
    const claimed = await relay.claim(10, 30);
    expect(claimed).toHaveLength(3);
    expect(await relay.countFailed()).toBe(0);
    const [e1, e2, e3] = claimed;
    await relay.bury(e1?.id ?? '', 'RangeError');
    await relay.bury(e2?.id ?? '', 'TypeError');
    await relay.ack([e3?.id ?? '']);
    expect(await relay.countFailed()).toBe(2);
    const failed = await relay.listFailed(10);
    expect(failed.map((f) => f.id).sort()).toEqual([e1?.id, e2?.id].sort());
    expect(failed.map((f) => f.tenantId).sort()).toEqual([A, B].sort());
    expect(failed[0]).toMatchObject({ attempts: 1, type: 'ob_a.item.created' });
    expect(typeof failed[0]?.failedAt).toBe('string');
    expect(failed.find((f) => f.id === e2?.id)?.lastError).toBe('TypeError');
    expect(await relay.listFailed(1)).toHaveLength(1);

    // findFailed : par identifiant, sans limite de page ; un événement sain ou inconnu est absent.
    const found = await relay.findFailed([e2?.id ?? '', e3?.id ?? '', newId()]);
    expect(found.map((f) => f.id)).toEqual([e2?.id]);
    expect(found[0]).toMatchObject({ tenantId: B, lastError: 'TypeError' });
    expect(await relay.findFailed([])).toEqual([]);

    // retryFailed : attempts à 0, failed_at nul, de nouveau réclamable ; un identifiant sain est ignoré.
    expect(await relay.retryFailed([e1?.id ?? '', e3?.id ?? ''])).toBe(1);
    const [row] = (await rows()).filter((r) => r.id === e1?.id);
    expect(row).toMatchObject({ attempts: 0, failed_at: null, last_error: null });
    const back = await relay.claim(10, 30);
    expect(back.map((e) => e.id)).toEqual([e1?.id]);
    expect(back[0]?.attempts).toBe(1);
    await relay.ack([e1?.id ?? '']);

    // discardFailed ne supprime que des événements en échec.
    expect(await relay.discardFailed([e3?.id ?? '', newId()])).toBe(0);
    expect(await relay.countFailed()).toBe(1);
    expect(await relay.discardFailed([e2?.id ?? ''])).toBe(1);
    expect(await relay.countFailed()).toBe(0);
    expect(await count('ob_a.outbox')).toBe(0);
  });

  it('retryFailed and discardFailed refuse a malformed identifier', async () => {
    await expect(relay.retryFailed(['x'])).rejects.toThrow(TypeError);
    await expect(relay.discardFailed(['x'])).rejects.toThrow(TypeError);
    await expect(relay.bury('x', 'TypeError')).rejects.toThrow(TypeError);
    await expect(relay.retryLater('x', 1)).rejects.toThrow(TypeError);
    await expect(relay.findFailed(['x'])).rejects.toThrow(TypeError);
    await expect(relay.listFailed(0)).rejects.toThrow(RangeError);
  });

  describe('bail expiré sans échec capté', () => {
    it('is not redelivered at once: the retry is spaced like after a caught failure', async () => {
      await clear();
      await publish(A);
      const [event] = await relay.claim(10, 600);
      expect(event?.attempts).toBe(1);
      await mdb.env.superuser.query(
        `update ob_a.outbox set claimed_until = now() - interval '1 second'`,
      );
      expect(await relay.claim(10, 30)).toEqual([]);
      const [row] = await rows();
      expect(row?.claimed_until).toBeNull();
      expect(row?.secs_until_available).toBeGreaterThan(30);
      expect(row?.secs_until_available).toBeLessThanOrEqual(60);
      await mdb.env.superuser.query('update ob_a.outbox set available_at = now()');
      expect((await relay.claim(10, 30)).map((e) => e.attempts)).toEqual([2]);
      await clear();
    });

    it('goes to the failed queue once the 10th attempt expired, and is never claimed again', async () => {
      await clear();
      await publish(A);
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const claimed = await relay.claim(10, 600);
        expect(claimed.map((e) => e.attempts)).toEqual([attempt]);
        await mdb.env.superuser.query(
          `update ob_a.outbox set claimed_until = now() - interval '1 second'`,
        );
        // Les 9 premières expirations espacent la reprise ; la 10e met l'événement dans la file.
        if (attempt < MAX_ATTEMPTS) {
          expect(await relay.claim(10, 30)).toEqual([]);
          await mdb.env.superuser.query('update ob_a.outbox set available_at = now()');
        }
      }
      expect(await relay.claim(10, 30)).toEqual([]);
      expect(await relay.countFailed()).toBe(1);
      const [failed] = await relay.listFailed(10);
      expect(failed).toMatchObject({ attempts: MAX_ATTEMPTS, lastError: LEASE_EXPIRED });
      await mdb.env.superuser.query('update ob_a.outbox set available_at = now()');
      expect(await relay.claim(10, 30)).toEqual([]);
      await clear();
    });
  });

  describe('lanes', () => {
    it('a filtered lane claims only its types', async () => {
      await clear();
      await publish(A, 'ob_a.item.created');
      await publish(A, 'ob_a.item.scanned');
      const claimed = await relay.claim(10, 30, { types: ['ob_a.item.scanned'] });
      expect(claimed.map((e) => e.type)).toEqual(['ob_a.item.scanned']);
      await relay.ack(claimed.map((e) => e.id));
      const rest = await relay.claim(10, 30, { types: [] });
      expect(rest).toEqual([]);
      const other = await relay.claim(10, 30);
      expect(other.map((e) => e.type)).toEqual(['ob_a.item.created']);
      await relay.ack(other.map((e) => e.id));
    });

    it('the default lane excludes those types', async () => {
      await clear();
      await publish(A, 'ob_a.item.created');
      await publish(A, 'ob_a.item.scanned');
      const claimed = await relay.claim(10, 30, { excludeTypes: ['ob_a.item.scanned'] });
      expect(claimed.map((e) => e.type)).toEqual(['ob_a.item.created']);
      await relay.ack(claimed.map((e) => e.id));
      await relay.ack((await relay.claim(10, 30)).map((e) => e.id));
    });

    it('two lanes claim at the same time on the same relay, without overlap', async () => {
      await clear();
      for (let i = 0; i < 5; i++) {
        await publish(A, 'ob_a.item.created');
        await publish(A, 'ob_a.item.scanned');
      }
      const [scan, rest] = await Promise.all([
        relay.claim(10, 30, { types: ['ob_a.item.scanned'] }),
        relay.claim(10, 30, { excludeTypes: ['ob_a.item.scanned'] }),
      ]);
      expect(scan.map((e) => e.type)).toEqual(Array(5).fill('ob_a.item.scanned'));
      expect(rest.map((e) => e.type)).toEqual(Array(5).fill('ob_a.item.created'));
      await relay.ack([...scan, ...rest].map((e) => e.id));
    });

    it('a priority event published after 100 others is claimed first', async () => {
      await clear();
      await mdb.open('ob_a').withTenant(A, async (tx) => {
        for (let i = 0; i < 100; i++) {
          await publishEvent(tx, 'ob_a', { type: 'ob_a.item.rescanned', payload: { i } });
        }
        await publishEvent(tx, 'ob_a', { type: 'ob_a.item.scanned', payload: {} });
      });
      const filter = { priorityTypes: ['ob_a.item.scanned'] };
      const [first] = await relay.claim(1, 30, filter);
      expect(first?.type).toBe('ob_a.item.scanned');
      const more = await relay.claim(3, 30, filter);
      expect(more.every((e) => e.type === 'ob_a.item.rescanned')).toBe(true);
      await clear();
    });

    it('returns the priority types first within a batch', async () => {
      await clear();
      await publish(A, 'ob_a.item.rescanned');
      await publish(A, 'ob_a.item.scanned');
      const claimed = await relay.claim(10, 30, { priorityTypes: ['ob_a.item.scanned'] });
      expect(claimed.map((e) => e.type)).toEqual(['ob_a.item.scanned', 'ob_a.item.rescanned']);
      await clear();
    });

    it('takes priority events through a (type, id) index, not a sort of every eligible event', async () => {
      const { rows: indexes } = await mdb.env.superuser.query<{ def: string }>(
        `select pg_get_indexdef(indexrelid) as def from pg_index where indrelid = 'ob_a.outbox'::regclass`,
      );
      expect(indexes.some((i) => /\(type, id\)/.test(i.def))).toBe(true);
    });

    it('with thousands of rescans queued, a late priority event is still claimed first, then the rest in order', async () => {
      await clear();
      await mdb.env.superuser.query(
        `insert into ob_a.outbox (tenant_id, type, payload)
         select $1, 'ob_a.item.rescanned', '{}' from generate_series(1, 3000)`,
        [A],
      );
      await publish(A, 'ob_a.item.scanned');
      await publish(A, 'ob_a.item.scanned');
      const claimed = await relay.claim(4, 30, { priorityTypes: ['ob_a.item.scanned'] });
      expect(claimed.map((e) => e.type)).toEqual([
        'ob_a.item.scanned',
        'ob_a.item.scanned',
        'ob_a.item.rescanned',
        'ob_a.item.rescanned',
      ]);
      await clear();
    });
  });

  describe('roles', () => {
    it('the module role cannot write the new columns, even on insert', async () => {
      for (const statement of [
        `insert into ob_a.outbox (type, payload, failed_at) values ('ob_a.x.y', '{}', now())`,
        `insert into ob_a.outbox (type, payload, attempts) values ('ob_a.x.y', '{}', 10)`,
        `insert into ob_a.outbox (type, payload, last_error) values ('ob_a.x.y', '{}', 'x')`,
      ]) {
        await expect(
          asRole('ng_ob_a', modulePassword('ob_a'), (c) => c.query(statement)),
        ).rejects.toThrow(/permission denied/);
      }
    });

    it('the relay can only change the columns of the queue, nothing else', async () => {
      await clear();
      await publish(A);
      for (const statement of [
        `update ob_a.outbox set type = 'ob_a.x.y'`,
        `update ob_a.outbox set payload = '{}'`,
        `update ob_a.outbox set tenant_id = gen_random_uuid()`,
        `update ob_a.outbox set created_at = now()`,
        `update ob_a.outbox set id = gen_random_uuid()`,
        `insert into ob_a.outbox (tenant_id, type, payload) values (gen_random_uuid(), 'ob_a.x.y', '{}')`,
        'truncate ob_a.outbox',
      ]) {
        await expect(
          asRole('ngr_ob_a', relayPassword('ob_a'), (c) => c.query(statement)),
        ).rejects.toThrow(/permission denied/);
      }
      await asRole('ngr_ob_a', relayPassword('ob_a'), (c) =>
        c.query(
          `update ob_a.outbox set claimed_until = now(), attempts = 1, available_at = now(),
                  failed_at = now(), last_error = 'TypeError'`,
        ),
      );
      await clear();
    });

    it('provisioning twice adds the columns to an older outbox without losing an event', async () => {
      await clear();
      await publish(A);
      await mdb.env.owner.query(
        'alter table ob_a.outbox drop column available_at, drop column failed_at, drop column last_error',
      );
      const before = await count('ob_a.outbox');
      await provisionModule(mdb.env.owner, {
        module: 'ob_a',
        password: modulePassword('ob_a'),
        relayPassword: relayPassword('ob_a'),
        scanPassword: scanPassword('ob_a'),
      });
      await provisionModule(mdb.env.owner, {
        module: 'ob_a',
        password: modulePassword('ob_a'),
        relayPassword: relayPassword('ob_a'),
        scanPassword: scanPassword('ob_a'),
      });
      expect(await count('ob_a.outbox')).toBe(before);
      const claimed = await relay.claim(10, 30);
      expect(claimed).toHaveLength(1);
      await relay.bury(claimed[0]?.id ?? '', 'TypeError');
      expect(await relay.countFailed()).toBe(1);
      await clear();
    });
  });
});
