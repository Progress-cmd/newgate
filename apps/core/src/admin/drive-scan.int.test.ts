// admin drive release | rescan : libération d'un contenu infecté ou inanalysable, nouvelle analyse (D-90, D-93).
import { createHash, randomBytes } from 'node:crypto';
import { DRIVE_MIGRATIONS_DIR } from '@newgate/module-drive';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId } from '@newgate/platform';
import {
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
  };
});

afterAll(async () => {
  await mdb.close();
});

const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
  (await mdb.env.superuser.query(sql, params)).rows as T[];

type Verdict = 'pending' | 'clean' | 'infected' | 'unscannable';

async function tenant(): Promise<string> {
  const id = newId();
  await q(
    `insert into tenancy.tenants (tenant_id, kind, name, plan_id) values ($1, 'organization', 'Acme', 'pro')`,
    [id],
  );
  return id;
}

async function blob(t: string, status: Verdict, reason?: string): Promise<string> {
  const id = newId();
  await q(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, scan_status, scan_reason, scan_signature,
                              scanned_seq)
     values ($1, $2, 1, $3, $4, $5, $6, $7)`,
    [
      t,
      id,
      createHash('sha256').update(randomBytes(8)).digest(),
      status,
      status === 'unscannable' ? (reason ?? 'encrypted') : null,
      status === 'infected' ? 'Test.Signature' : null,
      status === 'pending' ? null : 1,
    ],
  );
  return id;
}

interface BlobRow {
  scan_status: string;
  scan_seq: string;
  released_at: Date | null;
  released_by: string | null;
  scan_queued_at: Date | null;
}
const rowOf = async (id: string): Promise<BlobRow> => {
  const [row] = await q<BlobRow>(
    `select scan_status, scan_seq::text, released_at, released_by::text, scan_queued_at
       from drive.blobs where blob_id = $1`,
    [id],
  );
  if (row === undefined) throw new Error('contenu introuvable');
  return row;
};

async function admin(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAdmin(['drive', ...args], env, {
    out: (l) => void out.push(l),
    err: (l) => void err.push(l),
  });
  return { code, out: out.join('\n'), err: err.join('\n'), all: [...out, ...err].join('\n') };
}

describe('admin drive release', () => {
  it('refuse sans --confirm, sans --reason ou avec une raison hors de la liste, et ne libère rien', async () => {
    const t = await tenant();
    const id = await blob(t, 'infected');
    const base = ['release', '--tenant', t, '--blob', id];
    for (const extra of [
      ['--reason', 'false-positive'],
      ['--confirm'],
      ['--reason', 'report-quarterly.pdf', '--confirm'],
    ]) {
      const result = await admin([...base, ...extra]);
      expect(result.code).toBe(1);
      expect(result.all).not.toContain('report-quarterly');
    }
    expect((await rowOf(id)).released_at).toBeNull();
  });

  it('libère un infected avec une raison de la liste et écrit une ligne de journal sans nom de fichier', async () => {
    const t = await tenant();
    const id = await blob(t, 'infected');
    const result = await admin([
      'release',
      '--tenant',
      t,
      '--blob',
      id,
      '--reason',
      'false-positive',
      '--confirm',
    ]);
    expect(result.code).toBe(0);
    const lines = result.out.split('\n').filter((l) => l.includes('drive.release'));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toEqual({
      event: 'drive.release',
      tenant: t,
      blob: id,
      reason: 'false-positive',
    });
    const row = await rowOf(id);
    expect(row.scan_status).toBe('infected');
    expect(row.released_at).toBeInstanceOf(Date);
    expect(row.released_by).toBe('00000000-0000-0000-0000-000000000000');
  });

  it('libère un unscannable, mais ni un clean, ni un pending, ni un too_large, ni un inconnu, ni un autre tenant', async () => {
    const t = await tenant();
    const other = await tenant();
    const ok = await blob(t, 'unscannable', 'bomb');
    const refused = [
      await blob(t, 'clean'),
      await blob(t, 'pending'),
      await blob(t, 'unscannable', 'too_large'),
      newId(),
      await blob(other, 'infected'),
    ];
    const run = (id: string) =>
      admin(['release', '--tenant', t, '--blob', id, '--reason', 'test', '--confirm']);
    expect((await run(ok)).code).toBe(0);
    for (const id of refused) expect((await run(id)).code, id).toBe(1);
    expect((await rowOf(refused[4] ?? '')).released_at).toBeNull();
    expect((await rowOf(refused[0] ?? '')).released_at).toBeNull();
  });

  it('exige un identifiant de tenant et de contenu valables', async () => {
    const { code } = await admin([
      'release',
      '--tenant',
      'x',
      '--blob',
      'y',
      '--reason',
      'test',
      '--confirm',
    ]);
    expect(code).toBe(1);
  });
});

describe('admin drive rescan', () => {
  const events = (t: string) =>
    q<{ payload: { blobId: string; seq: number } }>(
      `select payload from drive.outbox where tenant_id = $1 and type = 'drive.blob.rescan'`,
      [t],
    );

  it('un contenu : incrémente la génération, remet en file, publie l’événement et garde le statut', async () => {
    const t = await tenant();
    const id = await blob(t, 'infected');
    const result = await admin(['rescan', '--tenant', t, '--blob', id]);
    expect(result.code).toBe(0);
    const row = await rowOf(id);
    expect(row.scan_status).toBe('infected');
    expect(row.scan_seq).toBe('2');
    expect(row.scan_queued_at).toBeInstanceOf(Date);
    expect((await events(t)).map((e) => e.payload)).toEqual([{ blobId: id, seq: 2 }]);
  });

  it('par statut : tous les contenus de ce statut dans ce tenant, aucun autre', async () => {
    const t = await tenant();
    const other = await tenant();
    const infected = [await blob(t, 'infected'), await blob(t, 'infected')];
    const clean = await blob(t, 'clean');
    const elsewhere = await blob(other, 'infected');
    const result = await admin(['rescan', '--tenant', t, '--status', 'infected']);
    expect(result.code).toBe(0);
    expect(result.all).toMatch(/2 contenu/);
    for (const id of infected) expect((await rowOf(id)).scan_seq).toBe('2');
    expect((await rowOf(clean)).scan_seq).toBe('1');
    expect((await rowOf(elsewhere)).scan_seq).toBe('1');
    expect((await events(t)).map((e) => e.payload.blobId).sort()).toEqual([...infected].sort());
    expect(await events(other)).toEqual([]);
  });

  it('refuse un contenu inconnu, un statut inconnu et l’absence de cible', async () => {
    const t = await tenant();
    expect((await admin(['rescan', '--tenant', t, '--blob', newId()])).code).toBe(1);
    expect((await admin(['rescan', '--tenant', t, '--status', 'sain'])).code).toBe(1);
    expect((await admin(['rescan', '--tenant', t])).code).toBe(1);
    const id = await blob(t, 'clean');
    expect((await admin(['rescan', '--tenant', t, '--blob', id, '--status', 'clean'])).code).toBe(
      1,
    );
    expect((await rowOf(id)).scan_seq).toBe('1');
  });
});
