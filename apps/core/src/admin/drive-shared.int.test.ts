// admin drive rescan-shared : nouvelle analyse régulière de ce qui est partagé (D-122, D-125).
import { createHash, randomBytes } from 'node:crypto';
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import { createDriveScanAdmin, DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  modulePassword,
  type ModuleTestDatabase,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';
import { rescanShared } from './drive-shared.ts';

let mdb: ModuleTestDatabase;
let backup: pg.Pool;
let env: Record<string, string>;

beforeAll(async () => {
  mdb = await startModuleTestDatabase({
    modules: [
      { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
      { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
      { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
    ],
  });
  env = {
    NEWGATE_DATABASE_URL_DRIVE: mdb.env.db.urlFor('ng_drive', modulePassword('drive')),
    NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
  };
  backup = new pg.Pool({ connectionString: env.NEWGATE_PG_BACKUP_URL, max: 1 });
});

afterAll(async () => {
  await backup.end();
  await mdb.close();
});

const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
  (await mdb.env.superuser.query(sql, params)).rows as T[];

beforeEach(async () => {
  await q(
    'truncate drive.blobs, drive.nodes, drive.versions, drive.outbox, authz.relations cascade',
  );
});

interface Space {
  t: string;
  owner: string;
  root: string;
}
async function space(): Promise<Space> {
  const [t, owner, root] = [newId(), newId(), newId()];
  await q(
    `insert into tenancy.tenants (tenant_id, kind, name, plan_id) values ($1, 'organization', 'Acme', 'pro')`,
    [t],
  );
  await q(
    `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, name, name_key)
     values ($1, $2, 'root', $3, $2, '', '')`,
    [t, root, owner],
  );
  return { t, owner, root };
}

async function blob(
  s: Space,
  { days = 8, status = 'clean', size = 1 }: { days?: number; status?: string; size?: number } = {},
): Promise<string> {
  const id = newId();
  await q(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, scan_status, scan_signature, scanned_seq, scanned_at)
     values ($1, $2, $3, $4, $5, $6, 1, now() - make_interval(days => $7))`,
    [
      s.t,
      id,
      size,
      createHash('sha256').update(randomBytes(8)).digest(),
      status,
      status === 'infected' ? 'Test.Sig' : null,
      days,
    ],
  );
  return id;
}

async function node(s: Space, parent: string, blobId: string | null): Promise<string> {
  const id = newId();
  await q(
    `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id)
     values ($1, $2, $3, $4, $5, $6, $8, $8, $7)`,
    [s.t, id, blobId === null ? 'folder' : 'file', s.owner, s.root, parent, blobId, id],
  );
  return id;
}

const share = (s: Space, nodeId: string, relation = 'viewer', subject = newId()) =>
  q(
    `insert into authz.relations (tenant_id, object_type, object_id, relation, subject_type, subject_id)
     values ($1, 'drive_node', $2, $3, 'user', $4)`,
    [s.t, nodeId, relation, subject],
  );

const requeued = async (): Promise<string[]> =>
  (
    await q<{ id: string }>(
      `select payload->>'blobId' as id from drive.outbox where type = 'drive.blob.rescan' order by created_at, id`,
    )
  ).map((r) => r.id);

/** Le worker rend un verdict pour tout ce qui est en file ; note combien l'étaient à la fois. */
const worker = (waits: number[] = []) => {
  return async () => {
    const done = await q(
      `update drive.blobs set scanned_seq = scan_seq, scanned_at = now()
        where scanned_seq < scan_seq returning blob_id`,
    );
    if (done.length > 0) waits.push(done.length);
  };
};
const run = (sleep: () => Promise<void>, limits = {}) => {
  const admin = createDriveScanAdmin({ db: mdb.open('drive') });
  return rescanShared({
    backup,
    rescan: (tenant, blobId) => admin.rescan(parseTenantId(tenant), { blobId }),
    sleep,
    ...limits,
  });
};

describe('admin drive rescan-shared (D-125)', () => {
  it('reprend ce qui est partagé, dossiers et versions compris, du plus ancien au plus récent, et rien d’autre', async () => {
    const s = await space();
    const other = await space();
    const [alone, inside, version, secret, recent, infected, elsewhere] = [
      await blob(s, { days: 9 }),
      await blob(s, { days: 30 }),
      await blob(s, { days: 20 }),
      await blob(s, { days: 90 }),
      await blob(s, { days: 6 }),
      await blob(s, { days: 90, status: 'infected' }),
      await blob(other, { days: 90 }),
    ];
    await share(s, await node(s, s.root, alone), 'editor');
    const folder = await node(s, s.root, null);
    await share(s, folder);
    const deep = await node(s, await node(s, folder, null), inside);
    await q(
      `insert into drive.versions (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       values ($1, $2, $3, $4, 1, $5, now())`,
      [s.t, newId(), deep, version, s.owner],
    );
    await node(s, folder, recent);
    await node(s, folder, infected);
    // Le droit du propriétaire n'est pas un partage.
    await share(s, await node(s, s.root, secret), 'owner', s.owner);
    await node(other, other.root, elsewhere);
    // Partagé dans l'autre espace, un identifiant de dossier qui ne l'est pas ici : rien d'ici n'est repris.
    const own = await node(s, s.root, null);
    await node(s, own, await blob(s, { days: 90 }));
    await share(other, own);

    expect(await run(worker())).toEqual({ done: 3, left: 0, stuck: 0, blocked: 0 });
    expect(await requeued()).toEqual([inside, version, alone]);
    // Restés utilisables, et pas repris avant une semaine.
    expect(await run(worker())).toEqual({ done: 0, left: 0, stuck: 0, blocked: 0 });
  });

  it('avance par petits lots, bornés aussi en volume, et attend leurs verdicts', async () => {
    const s = await space();
    const folder = await node(s, s.root, null);
    await share(s, folder);
    for (let i = 0; i < 45; i += 1) await node(s, folder, await blob(s, { days: 50 }));
    for (let i = 0; i < 2; i += 1) {
      await node(s, folder, await blob(s, { days: 10, size: 200 * 2 ** 20 }));
    }
    const waits: number[] = [];
    expect(await run(worker(waits))).toEqual({ done: 47, left: 0, stuck: 0, blocked: 0 });
    expect(waits).toEqual([20, 20, 6, 1]);
  });

  it('un contenu sans verdict n’arrête pas les autres', async () => {
    const s = await space();
    const folder = await node(s, s.root, null);
    await share(s, folder);
    const lost = await blob(s, { days: 99 });
    await node(s, folder, lost);
    for (let i = 0; i < 25; i += 1) await node(s, folder, await blob(s));
    let clock = 0;
    const sleep = async () => {
      clock += 60_000;
      await q(
        `update drive.blobs set scanned_seq = scan_seq, scanned_at = now()
          where scanned_seq < scan_seq and blob_id <> $1`,
        [lost],
      );
    };
    expect(await run(sleep, { now: () => clock })).toEqual({
      done: 25,
      left: 0,
      stuck: 1,
      blocked: 0,
    });
  });

  it('compte ce qui n’est plus sain, le but de cette analyse', async () => {
    const s = await space();
    const folder = await node(s, s.root, null);
    await share(s, folder);
    const bad = await blob(s);
    await node(s, folder, bad);
    await node(s, folder, await blob(s));
    const sleep = async () => {
      await q(
        `update drive.blobs set scan_status = 'infected', scan_signature = 'Test.Sig' where blob_id = $1`,
        [bad],
      );
      await worker()();
    };
    expect(await run(sleep)).toEqual({ done: 2, left: 0, stuck: 0, blocked: 1 });
  });

  it('s’arrête quand deux lots de suite n’ont aucun verdict', async () => {
    const s = await space();
    const folder = await node(s, s.root, null);
    await share(s, folder);
    for (let i = 0; i < 45; i += 1) await node(s, folder, await blob(s));
    let clock = 0;
    const silent = () => {
      clock += 60_000;
      return Promise.resolve();
    };
    expect(await run(silent, { now: () => clock })).toEqual({
      done: 0,
      left: 5,
      stuck: 40,
      blocked: 0,
    });
    expect(await requeued()).toHaveLength(40);
    // Le lendemain, ce qui attend encore n'est pas redemandé.
    await q(`update drive.blobs set scanned_at = now() where scan_seq = 1`);
    expect(await run(silent, { now: () => clock })).toEqual({
      done: 0,
      left: 0,
      stuck: 0,
      blocked: 0,
    });
  });

  it('s’arrête à la fin du temps prévu : le reste attend la nuit suivante', async () => {
    const s = await space();
    const folder = await node(s, s.root, null);
    await share(s, folder);
    for (let i = 0; i < 25; i += 1) await node(s, folder, await blob(s));
    let clock = 0;
    const slow = async () => {
      clock += 8 * 60_000;
      await worker()();
    };
    expect(await run(slow, { now: () => clock, maxMinutes: 5 })).toEqual({
      done: 20,
      left: 5,
      stuck: 0,
      blocked: 0,
    });
  });

  it('la commande dit ce qu’elle a fait, sans nom ni option', async () => {
    const admin = async (args: string[]) => {
      const lines: string[] = [];
      const io = { out: (l: string) => void lines.push(l), err: (l: string) => void lines.push(l) };
      return { code: await runAdmin(['drive', 'rescan-shared', ...args], env, io), lines };
    };
    expect(await admin([])).toEqual({
      code: 0,
      lines: [
        '✓ 0 contenu(s) partagé(s) analysé(s) de nouveau, dont 0 bloqué(s) ; 0 pour la prochaine fois',
      ],
    });
    expect((await admin(['--tenant', newId()])).code).toBe(1);
  });
});
