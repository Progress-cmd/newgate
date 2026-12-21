// admin events failed : file des échecs de l'outbox (D-91), avec le rôle relais ngr_<module>.
import { DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId } from '@newgate/platform';
import {
  type ModuleTestDatabase,
  relayPassword,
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
    NEWGATE_RELAY_DATABASE_URL_DRIVE: mdb.env.db.urlFor('ngr_drive', relayPassword('drive')),
    NEWGATE_RELAY_DATABASE_URL_TENANCY: mdb.env.db.urlFor('ngr_tenancy', relayPassword('tenancy')),
  };
});

afterAll(async () => {
  await mdb.close();
});

const SECRET_PAYLOAD = 'contenu-secret-du-payload';

/** Un événement de la file des échecs (ou, sans `failed`, un événement ordinaire). */
async function seed(
  module: 'drive' | 'tenancy',
  opts: { failed?: boolean; lastError?: string } = {},
): Promise<{ id: string; tenant: string }> {
  const id = newId();
  const tenant = newId();
  await mdb.env.superuser.query(
    `insert into ${module}.outbox (id, tenant_id, type, payload, attempts, failed_at, last_error)
     values ($1, $2, 'drive.test.event', $3, 10, ${opts.failed === false ? 'null' : 'now()'}, $4)`,
    [
      id,
      tenant,
      JSON.stringify({ secret: SECRET_PAYLOAD }),
      opts.failed === false ? null : (opts.lastError ?? 'Error'),
    ],
  );
  return { id, tenant };
}

async function run(args: string[], overrides: Record<string, string | undefined> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAdmin(
    ['events', 'failed', ...args],
    { ...env, ...overrides },
    {
      out: (l) => void out.push(l),
      err: (l) => void err.push(l),
    },
  );
  return { code, out, err, text: [...out, ...err].join('\n') };
}

const state = async (module: string, id: string) =>
  (
    await mdb.env.superuser.query<{ failed: boolean; attempts: number }>(
      `select failed_at is not null as failed, attempts from ${module}.outbox where id = $1`,
      [id],
    )
  ).rows[0];

describe('admin events failed list', () => {
  it('shows identifier, tenant, type, attempts, date and error name, nothing else', async () => {
    const { id, tenant } = await seed('drive', { lastError: 'S3Unavailable' });
    const alive = await seed('drive', { failed: false });
    const { code, out, text } = await run(['list', '--module', 'drive']);
    expect(code).toBe(0);
    const lines = out.map((l) => JSON.parse(l) as Record<string, unknown>);
    const mine = lines.find((l) => l.id === id);
    expect(mine).toEqual({
      module: 'drive',
      id,
      tenantId: tenant,
      type: 'drive.test.event',
      attempts: 10,
      failedAt: expect.any(String) as unknown,
      lastError: 'S3Unavailable',
    });
    expect(text).not.toContain(SECRET_PAYLOAD);
    expect(text).not.toContain(alive.id);
  });

  it('lists every module whose relay URL is set, and honours --limit', async () => {
    const a = await seed('drive');
    const b = await seed('tenancy');
    const all = (await run(['list'])).out.map((l) => JSON.parse(l) as { id: string });
    expect(all.map((l) => l.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const one = await run(['list', '--module', 'drive', '--limit', '1']);
    expect(one.out).toHaveLength(1);
  });

  it('refuses an unknown module and a missing relay URL, naming the variable', async () => {
    const unknown = await run(['list', '--module', 'nope']);
    expect(unknown.code).toBe(1);
    expect(unknown.text).toContain('nope');
    const missing = await run(['list', '--module', 'drive'], {
      NEWGATE_RELAY_DATABASE_URL_DRIVE: undefined,
    });
    expect(missing.code).toBe(1);
    expect(missing.text).toContain('NEWGATE_RELAY_DATABASE_URL_DRIVE');
    const none = await run(['list'], {
      NEWGATE_RELAY_DATABASE_URL_DRIVE: undefined,
      NEWGATE_RELAY_DATABASE_URL_TENANCY: undefined,
    });
    expect(none.code).toBe(1);
    expect(none.text).toContain('NEWGATE_RELAY_DATABASE_URL_');
  });

  it('does not echo the connection string of a bad URL', async () => {
    const { code, text } = await run(['list', '--module', 'drive'], {
      NEWGATE_RELAY_DATABASE_URL_DRIVE: 'mysql://ngr:s3cret@db/x',
    });
    expect(code).toBe(1);
    expect(text).not.toContain('s3cret');
  });
});

describe('admin events failed retry', () => {
  it('puts events back in circulation, one journal line each', async () => {
    const [a, b] = [await seed('drive'), await seed('drive')];
    const { code, out, text } = await run(['retry', a.id, b.id, '--module', 'drive']);
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    expect(JSON.parse(out[0] ?? '')).toMatchObject({
      action: 'retry',
      module: 'drive',
      id: a.id,
      tenantId: a.tenant,
      type: 'drive.test.event',
      attempts: 10,
      lastError: 'Error',
    });
    expect(text).not.toContain(SECRET_PAYLOAD);
    expect(await state('drive', a.id)).toEqual({ failed: false, attempts: 0 });
    expect(await state('drive', b.id)).toEqual({ failed: false, attempts: 0 });
  });

  it('retries the whole queue of a module with --all --module, and not another module', async () => {
    const [a, other] = [await seed('drive'), await seed('tenancy')];
    const { code, out } = await run(['retry', '--all', '--module', 'drive']);
    expect(code).toBe(0);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect((await state('drive', a.id))?.failed).toBe(false);
    expect((await state('tenancy', other.id))?.failed).toBe(true);
  });

  it('refuses --all without a module, and no target at all', async () => {
    expect((await run(['retry', '--all'])).code).toBe(1);
    expect((await run(['retry'])).code).toBe(1);
    expect((await run(['retry', 'pas-un-uuid'])).code).toBe(1);
  });

  it('answers 1 for an identifier that is not in the queue, and still treats the others', async () => {
    const a = await seed('drive');
    const alive = await seed('drive', { failed: false });
    const { code, err } = await run(['retry', newId(), a.id, alive.id]);
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/introuvable|absent/);
    expect((await state('drive', a.id))?.failed).toBe(false);
  });
});

describe('an identifier beyond the first page of the queue', () => {
  /** Plus de lignes en échec que la page de listFailed, toutes plus anciennes que la cible. */
  async function fill(): Promise<string> {
    await mdb.env.superuser.query(
      `insert into drive.outbox (id, tenant_id, type, payload, attempts, failed_at, last_error)
       select gen_random_uuid(), gen_random_uuid(), 'drive.test.filler', '{}', 10,
              now() - interval '1 day' - make_interval(secs => g), 'Error'
         from generate_series(1, 1005) g`,
    );
    return (await seed('drive')).id;
  }
  const clean = () =>
    mdb.env.superuser.query(`delete from drive.outbox where type = 'drive.test.filler'`);

  it('is retried, not reported missing, with its journal line', async () => {
    const id = await fill();
    try {
      const { code, out, err } = await run(['retry', id, '--module', 'drive']);
      expect(err.join('\n')).not.toMatch(/introuvable/);
      expect(code).toBe(0);
      expect(out.map((l) => JSON.parse(l) as { id: string })).toEqual([
        expect.objectContaining({ id, type: 'drive.test.event', attempts: 10 }),
      ]);
      expect((await state('drive', id))?.failed).toBe(false);
    } finally {
      await clean();
    }
  });

  it('is discarded, not reported missing', async () => {
    const id = await fill();
    try {
      const { code, err } = await run(['discard', id, '--confirm', '--module', 'drive']);
      expect(err.join('\n')).not.toMatch(/introuvable/);
      expect(code).toBe(0);
      expect(await state('drive', id)).toBeUndefined();
    } finally {
      await clean();
    }
  });
});

describe('admin events failed discard', () => {
  it('refuses without --confirm and touches nothing', async () => {
    const a = await seed('drive');
    const { code, text } = await run(['discard', a.id]);
    expect(code).toBe(1);
    expect(text).toContain('--confirm');
    expect((await state('drive', a.id))?.failed).toBe(true);
  });

  it('deletes with --confirm, one journal line each, and never an event still alive', async () => {
    const a = await seed('drive');
    const alive = await seed('drive', { failed: false });
    const { code, out, text } = await run(['discard', a.id, alive.id, '--confirm']);
    expect(code).toBe(1);
    expect(out.map((l) => JSON.parse(l) as { action: string; id: string })).toEqual([
      expect.objectContaining({ action: 'discard', id: a.id }),
    ]);
    expect(text).not.toContain(SECRET_PAYLOAD);
    expect(await state('drive', a.id)).toBeUndefined();
    expect(await state('drive', alive.id)).toMatchObject({ failed: false });
  });
});
