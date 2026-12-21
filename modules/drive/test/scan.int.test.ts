import { randomBytes } from 'node:crypto';
import { newId, type TenantId } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanStateOf } from '../src/infra/scans.ts';
import { BLOB_RESCAN, BLOB_STORED, SCAN_EVENT_TYPES } from '../src/index.ts';
import { type DriveFixture, startDriveFixture, streamOf, uploadFile } from './support.ts';

let f: DriveFixture;

beforeAll(async () => {
  f = await startDriveFixture();
});

afterAll(async () => {
  await f.close();
});

const sql = async <T extends object>(query: string, params: unknown[] = []): Promise<T[]> =>
  (await f.mdb.env.superuser.query(query, params)).rows as T[];

interface BlobRow {
  scan_status: string;
  scan_seq: string;
  scanned_seq: string | null;
  origin: string;
  created_by: string | null;
  scan_queued_at: Date | null;
  blob_id: string;
}

const blobOf = async (t: TenantId, nodeId: string): Promise<BlobRow> => {
  const [row] = await sql<BlobRow>(
    `select b.scan_status, b.scan_seq::text, b.scanned_seq::text, b.origin, b.created_by::text,
            b.scan_queued_at, b.blob_id::text
       from drive.nodes n join drive.blobs b on b.tenant_id = n.tenant_id and b.blob_id = n.blob_id
      where n.tenant_id = $1 and n.node_id = $2`,
    [t, nodeId],
  );
  if (row === undefined) throw new Error('contenu introuvable');
  return row;
};

const events = (t: TenantId, type: string) =>
  sql<{ payload: { blobId: string; seq: number }; available_at: Date; created_at: Date }>(
    `select payload, available_at, created_at from drive.outbox where tenant_id = $1 and type = $2`,
    [t, type],
  );

describe('événements', () => {
  it('exposent les noms et la liste de la voie d’analyse', () => {
    expect(BLOB_STORED).toBe('drive.blob.stored');
    expect(BLOB_RESCAN).toBe('drive.blob.rescan');
    expect(SCAN_EVENT_TYPES).toEqual([BLOB_STORED, BLOB_RESCAN]);
  });
});

describe('contenus créés : statut, origine, déposant, événement', () => {
  it('un téléversement terminé crée un contenu pending, origine upload, déposé par l’acteur, avec un seul événement', async () => {
    const { t, actor, root } = await f.tenant();
    const node = await uploadFile(f.drive, t, actor, root, 'a.txt', randomBytes(20));
    const blob = await blobOf(t, node.nodeId);
    expect(blob).toMatchObject({
      scan_status: 'pending',
      scan_seq: '1',
      scanned_seq: null,
      origin: 'upload',
      created_by: actor.userId,
    });
    expect(blob.scan_queued_at).toBeInstanceOf(Date);
    const stored = await events(t, BLOB_STORED);
    expect(stored.map((e) => e.payload)).toEqual([{ blobId: blob.blob_id, seq: 1 }]);
    // Immédiat, pas différé.
    expect(stored[0]?.available_at.getTime() ?? Infinity).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await events(t, BLOB_RESCAN)).toEqual([]);
  });

  it('un enregistrement de l’éditeur crée un contenu origine editor, déposé par l’acteur', async () => {
    const { t, actor, root } = await f.tenant();
    const office = f.makeOffice();
    const doc = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(40)]);
    const node = await uploadFile(f.drive, t, actor, root, 'a.docx', doc);
    const session = await office.open(t, actor, node.nodeId);
    const resolved = await office.resolve(session.accessToken, node.nodeId);
    if (resolved === null) throw new Error('session attendue');
    expect(await office.lock(resolved, 'lock-1')).toEqual({ ok: true });
    const saved = await office.save(
      resolved,
      'lock-1',
      streamOf(Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(30)])),
      34,
    );
    expect(saved.ok).toBe(true);
    const blob = await blobOf(t, node.nodeId);
    expect(blob).toMatchObject({
      origin: 'editor',
      created_by: actor.userId,
      scan_status: 'pending',
    });
    const stored = await events(t, BLOB_STORED);
    expect(stored.map((e) => e.payload.blobId)).toContain(blob.blob_id);
    expect(stored).toHaveLength(2);
  });

  it('un document vierge crée un contenu origine template, déposé par l’acteur', async () => {
    const { t, actor, root } = await f.tenant();
    const node = await f.makeOffice().create(t, actor, root, { kind: 'document', name: 'Vierge' });
    const blob = await blobOf(t, node.nodeId);
    expect(blob).toMatchObject({
      origin: 'template',
      created_by: actor.userId,
      scan_status: 'pending',
    });
    expect((await events(t, BLOB_STORED)).map((e) => e.payload)).toEqual([
      { blobId: blob.blob_id, seq: 1 },
    ]);
  });

  it('un contenu d’avant la migration se lit pending, origine upload, sans déposant ni file', async () => {
    const { t } = await f.tenant();
    const blobId = newId();
    // Insertion sans aucune colonne d'analyse : l'état d'une ligne existante au passage de la migration.
    await sql(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values ($1, $2, 0, $3)`,
      [t, blobId, randomBytes(32)],
    );
    const [row] = await sql<BlobRow>(
      `select scan_status, scan_seq::text, scanned_seq::text, origin, created_by::text,
              scan_queued_at, blob_id::text from drive.blobs where blob_id = $1`,
      [blobId],
    );
    expect(row).toMatchObject({
      scan_status: 'pending',
      origin: 'upload',
      created_by: null,
      scan_queued_at: null,
      scan_seq: '1',
    });
    const state = await f.mdb.open('drive').withTenant(t, (tx) => scanStateOf(tx, blobId));
    expect(state).toEqual({
      scan: { status: 'pending', reason: null, signature: null, released: false, origin: 'upload' },
      depositorId: null,
    });
  });

  it('un échec de finalisation ne publie aucun événement', async () => {
    const { t, actor, root } = await f.tenant();
    await uploadFile(f.drive, t, actor, root, 'a.txt', randomBytes(5));
    await expect(uploadFile(f.drive, t, actor, root, 'a.txt', randomBytes(5))).rejects.toThrow();
    expect(await events(t, BLOB_STORED)).toHaveLength(1);
  });
});

describe('contraintes du schéma', () => {
  const insert = async (cols: string, values: unknown[]) => {
    const { t } = await f.tenant();
    const marks = values.map((_, i) => `$${String(i + 4)}`).join(', ');
    return sql(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, ${cols}) values ($1, $2, 0, $3, ${marks})`,
      [t, newId(), randomBytes(32), ...values],
    );
  };

  it.each([
    ['une raison sans unscannable', 'scan_status, scan_reason', ['clean', 'bomb']],
    ['unscannable sans raison', 'scan_status', ['unscannable']],
    ['un statut inconnu', 'scan_status', ['ok']],
    ['une raison inconnue', 'scan_status, scan_reason', ['unscannable', 'weird']],
    ['une origine inconnue', 'origin', ['import']],
    ['une signature sur un contenu sain', 'scan_status, scan_signature', ['clean', 'X']],
    [
      'une signature sur too_large',
      'scan_status, scan_reason, scan_signature',
      ['unscannable', 'too_large', 'X'],
    ],
    ['une signature démesurée', 'scan_status, scan_signature', ['infected', 'x'.repeat(129)]],
    [
      'la libération d’un contenu sain',
      'scan_status, released_at, released_by',
      ['clean', new Date(), newId()],
    ],
    ['la libération d’un contenu en attente', 'released_at, released_by', [new Date(), newId()]],
  ])('refuse %s', async (_name, cols, values) => {
    await expect(insert(cols, values)).rejects.toMatchObject({
      code: '23514',
    });
  });

  it.each([
    ['infecté avec signature', 'scan_status, scan_signature', ['infected', 'Eicar-Test-Signature']],
    [
      'archive piégée avec signature heuristique',
      'scan_status, scan_reason, scan_signature',
      ['unscannable', 'bomb', 'Heuristics.Limits.Exceeded'],
    ],
    ['infecté libéré', 'scan_status, released_at, released_by', ['infected', new Date(), newId()]],
    [
      'trop gros libéré',
      'scan_status, scan_reason, released_at, released_by',
      ['unscannable', 'too_large', new Date(), newId()],
    ],
  ])('accepte %s', async (_name, cols, values) => {
    await expect(insert(cols, values)).resolves.toBeDefined();
  });
});

describe('isolation', () => {
  it('Bob ne lit aucun statut d’Alice ; RLS couverte', async () => {
    const alice = await f.tenant();
    const bob = await f.tenant();
    const node = await uploadFile(
      f.drive,
      alice.t,
      alice.actor,
      alice.root,
      'a.txt',
      randomBytes(8),
    );
    const blob = await blobOf(alice.t, node.nodeId);
    const db = f.mdb.open('drive');
    expect(await db.withTenant(bob.t, (tx) => scanStateOf(tx, blob.blob_id))).toBeNull();
    const seen = await db.withTenant(bob.t, (tx) =>
      tx.execute(`select scan_status from drive.blobs`),
    );
    expect(seen.rows).toEqual([]);
    await assertRlsCoverage(f.mdb.env.superuser, 'drive');
  });
});

describe('rôle d’analyse ngw_drive', () => {
  let scanner: pg.Pool;
  let a: Awaited<ReturnType<DriveFixture['tenant']>>;
  let b: Awaited<ReturnType<DriveFixture['tenant']>>;
  let blobA: BlobRow;
  let blobB: BlobRow;

  beforeAll(async () => {
    scanner = f.mdb.openScan('drive');
    a = await f.tenant();
    b = await f.tenant();
    blobA = await blobOf(
      a.t,
      (await uploadFile(f.drive, a.t, a.actor, a.root, 'a', randomBytes(8))).nodeId,
    );
    blobB = await blobOf(
      b.t,
      (await uploadFile(f.drive, b.t, b.actor, b.root, 'b', randomBytes(8))).nodeId,
    );
  });
  /** Exécute une requête sous un tenant, comme le fera le gestionnaire (`set_config` local à la transaction). */
  async function asScanner(tenant: string | null, query: string, params: unknown[] = []) {
    const client = await scanner.connect();
    try {
      await client.query('begin');
      // Comme withTenant : set_config est interdit aux rôles de module ; la valeur est un UUID de test.
      if (tenant !== null) await client.query(`set local app.tenant_id = '${tenant}'`);
      return await client.query(query, params);
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  it.each([
    'select * from drive.nodes',
    'select * from drive.versions',
    'select * from drive.download_tickets',
    'select * from drive.edit_tokens',
    'select * from drive.edit_locks',
    'select * from drive.uploads',
    'select * from drive.usage',
    'select * from drive.outbox',
    'select created_by from drive.blobs',
    'select origin from drive.blobs',
    'select scan_queued_at from drive.blobs',
    'select scan_signature from drive.blobs',
    'select scan_reason from drive.blobs',
    'select * from drive.blobs',
    'select count(*) from drive.blobs where created_by is null',
  ])('refuse la lecture : %s', async (query) => {
    await expect(asScanner(a.t, query)).rejects.toMatchObject({ code: '42501' });
  });

  it('lit les colonnes de la liste, sous son tenant seulement', async () => {
    const own = await asScanner(
      a.t,
      `select tenant_id, blob_id, size_bytes, sha256, scan_status, scan_seq, scanned_seq from drive.blobs`,
    );
    expect(own.rows.map((r: { blob_id: string }) => r.blob_id)).toEqual([blobA.blob_id]);
    expect(own.rows.map((r: { blob_id: string }) => r.blob_id)).not.toContain(blobB.blob_id);
  });

  it('ne voit aucune ligne sans app.tenant_id', async () => {
    const none = await asScanner(null, `select blob_id from drive.blobs`);
    expect(none.rows).toEqual([]);
    const empty = await asScanner('', `select blob_id from drive.blobs`);
    expect(empty.rows).toEqual([]);
  });

  it.each([
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values (gen_random_uuid(), gen_random_uuid(), 0, '\\x00')`,
    'delete from drive.blobs',
    'update drive.blobs set size_bytes = 1',
    `update drive.blobs set sha256 = '\\x00'`,
    `update drive.blobs set origin = 'editor'`,
    'update drive.blobs set created_by = gen_random_uuid()',
    'update drive.blobs set scan_seq = 9',
    'update drive.blobs set scan_queued_at = now()',
    `update drive.blobs set tenant_id = gen_random_uuid()`,
    `update drive.blobs set scan_status = 'clean' where created_by is not null`,
    'truncate drive.blobs',
    `update drive.nodes set name = 'x'`,
    'delete from drive.uploads',
    `insert into drive.outbox (type, payload) values ('x', '{}')`,
  ])('refuse : %s', async (query) => {
    await expect(asScanner(a.t, query)).rejects.toMatchObject({ code: '42501' });
  });

  it('écrit un verdict sur son tenant, sans toucher à celui de Bob', async () => {
    const own = await asScanner(
      a.t,
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Eicar-Test-Signature',
              scanned_at = now(), scan_engine = 'ClamAV test', scanned_seq = 1
        where blob_id = $1`,
      [blobA.blob_id],
    );
    expect(own.rowCount).toBe(1);
    // Une mise à jour qui vise le contenu de Bob sous le tenant d'Alice ne touche rien.
    const other = await asScanner(
      a.t,
      `update drive.blobs set scan_status = 'clean', scanned_seq = 1 where blob_id = $1`,
      [blobB.blob_id],
    );
    expect(other.rowCount).toBe(0);
    // Chaque test annule sa transaction : rien n'a changé chez Bob.
    const [still] = await sql<{ scan_status: string }>(
      `select scan_status from drive.blobs where blob_id = $1`,
      [blobB.blob_id],
    );
    expect(still?.scan_status).toBe('pending');
  });
});
