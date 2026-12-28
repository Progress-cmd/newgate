// Rattrapage de l'analyse des contenus existants, état de l'analyse et santé (D-91, D-93).
import { createHash, randomBytes } from 'node:crypto';
import {
  BACKFILL_BATCH,
  BLOB_RESCAN,
  createDriveScanAdmin,
  DRIVE_MIGRATIONS_DIR,
} from '@newgate/module-drive';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { createModuleDatabase, newId, parseTenantId } from '@newgate/platform';
import {
  BACKUP_PASSWORD,
  modulePassword,
  type ModuleTestDatabase,
  relayPassword,
  startModuleTestDatabase,
} from '@newgate/platform/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAdmin } from './cli.ts';
import { backfillDriveScan } from './drive-scan.ts';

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
    NEWGATE_PG_OWNER_URL: mdb.env.ownerUrl,
    NEWGATE_PG_BACKUP_URL: mdb.env.db.urlFor('newgate_backup', BACKUP_PASSWORD),
    NEWGATE_RELAY_DATABASE_URL_DRIVE: mdb.env.db.urlFor('ngr_drive', relayPassword('drive')),
  };
});

afterAll(async () => {
  await mdb.close();
});

const q = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
  (await mdb.env.superuser.query(sql, params)).rows as T[];

async function tenant(): Promise<string> {
  const id = newId();
  await q(
    `insert into tenancy.tenants (tenant_id, kind, name, plan_id) values ($1, 'organization', 'Acme', 'pro')`,
    [id],
  );
  return id;
}

/** `n` contenus d'avant la migration : en attente, jamais mis en file. */
async function legacyBlobs(t: string, n: number): Promise<string[]> {
  const rows = await q<{ blob_id: string }>(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
     select $1, gen_random_uuid(), 1, sha256(g::text::bytea) from generate_series(1, $2::int) g
     returning blob_id::text`,
    [t, n],
  );
  return rows.map((r) => r.blob_id);
}

/** Fichiers citant ces contenus : ils deviennent des contenus courants. */
async function makeCurrent(t: string, blobIds: string[]): Promise<void> {
  const root = newId();
  await q(
    `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, name, name_key)
     values ($1, $2, 'root', $3, $2, '', '')`,
    [t, root, newId()],
  );
  let i = 0;
  for (const blobId of blobIds) {
    i += 1;
    await q(
      `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id)
       values ($1, $2, 'file', $3, $4, $4, $5, $5, $6)`,
      [t, newId(), newId(), root, `report-quarterly-${String(i)}.pdf`, blobId],
    );
  }
}

async function verdictBlob(
  t: string,
  status: 'clean' | 'infected' | 'unscannable',
  readThrough = status === 'clean',
): Promise<string> {
  const id = newId();
  await q(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, scan_status, scan_signature, scanned_seq, read_through, scan_reason)
     values ($1, $2, 1, $3, $4, $5, 1, $6, $7)`,
    [
      t,
      id,
      createHash('sha256').update(randomBytes(8)).digest(),
      status,
      status === 'infected' ? 'Test.Sig' : null,
      readThrough,
      status === 'unscannable' ? 'limits' : null,
    ],
  );
  // Déjà vu par l'analyse d'aujourd'hui, qui dit s'il porte des macros (D-125) et si c'est un texte (D-127).
  if (status === 'clean')
    await q(`update drive.blobs set macros = false, media_type = 'text/plain' where blob_id = $1`, [
      id,
    ]);
  return id;
}

const rescanEvents = (t: string) =>
  q<{ blobId: string; seq: number }>(
    `select payload->>'blobId' as "blobId", (payload->>'seq')::int as seq
       from drive.outbox where tenant_id = $1 and type = '${BLOB_RESCAN}'`,
    [t],
  );

const admin = async (args: string[], extra: Record<string, string> = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runAdmin(
    args,
    { ...env, ...extra },
    {
      out: (l) => void out.push(l),
      err: (l) => void err.push(l),
    },
  );
  return { code, out, err, all: [...out, ...err].join('\n') };
};

describe('admin drive scan-backfill', () => {
  it('publie un événement par contenu en attente, une seule fois, tenant par tenant', async () => {
    const a = await tenant();
    const b = await tenant();
    await legacyBlobs(a, 700);
    await legacyBlobs(b, 500);
    const first = await admin(['drive', 'scan-backfill']);
    expect(first.code).toBe(0);
    expect((await rescanEvents(a)).length).toBe(700);
    expect((await rescanEvents(b)).length).toBe(500);
    const second = await admin(['drive', 'scan-backfill']);
    expect(second.code).toBe(0);
    expect((await rescanEvents(a)).length).toBe(700);
    expect((await rescanEvents(b)).length).toBe(500);
    // Chaque événement porte la génération du contenu.
    expect((await rescanEvents(a)).every((e) => e.seq === 1)).toBe(true);
    const [left] = await q<{ n: number }>(
      `select count(*)::int as n from drive.blobs where tenant_id = $1 and scan_queued_at is null`,
      [a],
    );
    expect(left?.n).toBe(0);
  });

  it('fait relire une seule fois les contenus sains d’avant la seconde lecture (D-122)', async () => {
    const t = await tenant();
    // Une instance en service : son premier rattrapage est fait, la seconde lecture n'existait pas.
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    await q(
      `delete from newgate_admin.data_migrations where tenant_id = $1 and name = 'second-read'`,
      [t],
    );
    const old = await verdictBlob(t, 'clean', false);
    await verdictBlob(t, 'clean');
    await verdictBlob(t, 'infected');
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toEqual([{ blobId: old, seq: 2 }]);
    // Il reste utilisable en attendant.
    expect(await q(`select scan_status from drive.blobs where blob_id = $1`, [old])).toEqual([
      { scan_status: 'clean' },
    ]);
    // Même reprise de zéro, elle ne redemande pas ce qui est déjà en file.
    const db = mdb.open('drive');
    expect(await createDriveScanAdmin({ db }).secondRead(parseTenantId(t))).toBe(0);
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toHaveLength(1);
  });

  it('fait relire les contenus sains dont on ne sait pas s’ils portent des macros, même après un retour arrière (D-125)', async () => {
    const t = await tenant();
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    const old = await verdictBlob(t, 'clean');
    await q(`update drive.blobs set macros = null where blob_id = $1`, [old]);
    await verdictBlob(t, 'clean');
    await verdictBlob(t, 'infected');
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toEqual([{ blobId: old, seq: 2 }]);
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toHaveLength(1);
  });

  it('fait relire une seule fois les contenus que la seconde lecture avait refusés (D-126)', async () => {
    const t = await tenant();
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    await q(
      `delete from newgate_admin.data_migrations where tenant_id = $1 and name = 'old-documents'`,
      [t],
    );
    const refused = await verdictBlob(t, 'unscannable');
    const locked = await verdictBlob(t, 'unscannable');
    await q(`update drive.blobs set scan_reason = 'encrypted' where blob_id = $1`, [locked]);
    await verdictBlob(t, 'clean');
    await verdictBlob(t, 'infected');
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toEqual([{ blobId: refused, seq: 2 }]);
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toHaveLength(1);
  });

  it('fait relire une seule fois les petits contenus sains sans type, pour l’aperçu des textes (D-127)', async () => {
    const t = await tenant();
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    await q(
      `delete from newgate_admin.data_migrations where tenant_id = $1 and name = 'text-preview'`,
      [t],
    );
    const untyped = await verdictBlob(t, 'clean');
    await q(`update drive.blobs set media_type = null where blob_id = $1`, [untyped]);
    const picture = await verdictBlob(t, 'clean');
    await q(`update drive.blobs set media_type = 'image/png' where blob_id = $1`, [picture]);
    const large = await verdictBlob(t, 'clean');
    await q(`update drive.blobs set size_bytes = 2097153, media_type = null where blob_id = $1`, [
      large,
    ]);
    await verdictBlob(t, 'infected');
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toEqual([{ blobId: untyped, seq: 2 }]);
    expect((await admin(['drive', 'scan-backfill'])).code).toBe(0);
    expect(await rescanEvents(t)).toHaveLength(1);
  });

  it('interrompu après le premier lot : la reprise publie le reste, sans doublon', async () => {
    const t = await tenant();
    const blobs = await legacyBlobs(t, BACKFILL_BATCH + 100);
    const db = mdb.open('drive');
    const driveAdmin = createDriveScanAdmin({ db });
    await expect(
      driveAdmin.backfill(parseTenantId(t), {
        afterBatch: () => {
          throw new Error('interruption injectée');
        },
      }),
    ).rejects.toThrow('interruption');
    expect((await rescanEvents(t)).length).toBe(BACKFILL_BATCH);
    expect(await driveAdmin.backfill(parseTenantId(t))).toBe(100);
    const ids = (await rescanEvents(t)).map((e) => e.blobId);
    expect(ids.length).toBe(blobs.length);
    expect(new Set(ids).size).toBe(blobs.length);
    expect(await driveAdmin.backfill(parseTenantId(t))).toBe(0);
  });

  it('une migration de données interrompue reprend au tenant interrompu et saute ceux qui sont faits', async () => {
    const done = parseTenantId(await tenant());
    const broken = parseTenantId(await tenant());
    await legacyBlobs(done, 3);
    await legacyBlobs(broken, BACKFILL_BATCH + 5);
    const db = mdb.open('drive');
    await expect(
      backfillDriveScan({
        db,
        owner: mdb.env.owner,
        tenants: [done, broken],
        name: 'resume-test',
        afterBatch: (_n, tenantId) => {
          if (tenantId === broken) throw new Error('interruption injectée');
        },
      }),
    ).rejects.toThrow('interruption');
    const result = await backfillDriveScan({
      db,
      owner: mdb.env.owner,
      tenants: [done, broken],
      name: 'resume-test',
    });
    expect(result).toEqual({ done: 1, skipped: 1 });
    expect((await rescanEvents(broken)).length).toBe(BACKFILL_BATCH + 5);
  });

  it('deux rattrapages simultanés ne publient aucun doublon', async () => {
    const a = parseTenantId(await tenant());
    const b = parseTenantId(await tenant());
    await legacyBlobs(a, 700);
    await legacyBlobs(b, 300);
    const db = mdb.open('drive');
    const other = new pg.Pool({ connectionString: mdb.env.ownerUrl, max: 1 });
    try {
      const run = (owner: pg.Pool) =>
        backfillDriveScan({ db, owner, tenants: [a, b], name: 'concurrent-test' });
      const [x, y] = await Promise.all([run(mdb.env.owner), run(other)]);
      expect(x.done + y.done).toBe(2);
      expect(x.skipped + y.skipped).toBe(2);
    } finally {
      await other.end();
    }
    for (const [t, n] of [
      [a, 700],
      [b, 300],
    ] as const) {
      const ids = (await rescanEvents(t)).map((e) => e.blobId);
      expect(ids.length).toBe(n);
      expect(new Set(ids).size).toBe(n);
    }
  });

  it('les contenus courants passent avant les versions', async () => {
    const t = await tenant();
    const blobs = await legacyBlobs(t, BACKFILL_BATCH + 50);
    const current = blobs.slice(-30); // ni les premiers ni dans l'ordre : l'ordre ne vient pas de l'identifiant
    await makeCurrent(t, current);
    await expect(
      createDriveScanAdmin({ db: mdb.open('drive') }).backfill(parseTenantId(t), {
        afterBatch: () => {
          throw new Error('stop');
        },
      }),
    ).rejects.toThrow('stop');
    const queued = new Set((await rescanEvents(t)).map((e) => e.blobId));
    expect(current.every((id) => queued.has(id))).toBe(true);
  });

  it("le coût du rattrapage est linéaire : pas de tri de tout l'arriéré à chaque lot", async () => {
    const t = await tenant();
    const blobs = await legacyBlobs(t, 20_000);
    // Un fichier sur deux cite un contenu : l'autre moitié, des versions, est écartée par le premier passage.
    const root = newId();
    await q(
      `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, name, name_key)
       values ($1, $2, 'root', $3, $2, '', '')`,
      [t, root, newId()],
    );
    await q(
      `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id)
       select $1, gen_random_uuid(), 'file', $2, $3, $3, 'f' || n, 'f' || n, b
         from unnest($4::uuid[]) with ordinality as u(b, n) where n % 2 = 0`,
      [t, newId(), root, blobs],
    );
    await q('analyze drive.blobs');
    await q('analyze drive.nodes');
    const tuplesRead = async (): Promise<number> => {
      const [row] = await q<{ n: string }>(
        `select (coalesce(sum(seq_tup_read), 0) + coalesce(sum(idx_tup_fetch), 0))::text as n
           from pg_stat_user_tables where schemaname = 'drive' and relname = 'blobs'`,
      );
      return Number(row?.n ?? 0);
    };
    const before = await tuplesRead();
    const db = createModuleDatabase({
      module: 'drive',
      connectionString: mdb.env.db.urlFor('ng_drive', modulePassword('drive')),
    });
    expect(await createDriveScanAdmin({ db }).backfill(parseTenantId(t))).toBe(20_000);
    await db.close(); // les connexions fermées publient leurs statistiques
    let read = 0;
    for (let i = 0; i < 40 && read < 20_000; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      read = (await tuplesRead()) - before;
    }
    // 40 lots : environ 20 000 lignes lues en tout (400 000 avec un tri de l'arriéré à chaque lot).
    expect(read).toBeGreaterThan(0);
    expect(read, 'lignes lues').toBeLessThan(120_000);
  }, 60_000);

  it('ne republie jamais un contenu qui a un verdict, ni un contenu déjà en file ; rescan le republie une fois, statut inchangé', async () => {
    const t = await tenant();
    const infected = await verdictBlob(t, 'infected');
    const clean = await verdictBlob(t, 'clean');
    await q(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, scan_queued_at)
       values ($1, $2, 1, $3, now())`,
      [t, newId(), createHash('sha256').update(randomBytes(8)).digest()],
    );
    await admin(['drive', 'scan-backfill']);
    expect(await rescanEvents(t)).toEqual([]);
    const result = await admin(['drive', 'rescan', '--tenant', t, '--blob', infected]);
    expect(result.code).toBe(0);
    expect(await rescanEvents(t)).toEqual([{ blobId: infected, seq: 2 }]);
    const [row] = await q<{ scan_status: string; scan_seq: string }>(
      `select scan_status, scan_seq::text from drive.blobs where blob_id = $1`,
      [infected],
    );
    expect(row).toEqual({ scan_status: 'infected', scan_seq: '2' });
    await admin(['drive', 'scan-backfill']);
    expect((await rescanEvents(t)).length).toBe(1);
    expect(clean).toBeDefined();
  });
});

describe('admin drive scan-status', () => {
  it('compte par statut, cite les infected et unscannable par identifiant, sans nom de fichier', async () => {
    const t = await tenant();
    const infected = await verdictBlob(t, 'infected');
    const [pending] = await legacyBlobs(t, 1);
    await makeCurrent(t, [infected, pending ?? '']);
    const result = await admin(['drive', 'scan-status']);
    expect(result.code).toBe(0);
    expect(result.all).toContain(infected);
    expect(result.all).not.toContain('report-quarterly');
    expect(result.all).not.toContain('.pdf');
    const lines = result.out.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(
      lines.some((l) => l.status === 'infected' && l.tenant === t && l.blob === infected),
    ).toBe(true);
    expect(lines.some((l) => l.status === 'pending' && typeof l.count === 'number')).toBe(true);
  });

  it('--check : 0 sans attente, 1 pour une analyse demandée depuis plus de 10 min', async () => {
    const t = await tenant();
    const [fresh] = await legacyBlobs(t, 1);
    await q(
      `update drive.blobs set scan_queued_at = now() - interval '9 minutes' where blob_id = $1`,
      [fresh],
    );
    expect((await admin(['drive', 'scan-status', '--check'])).code).toBe(0);
    await q(
      `update drive.blobs set scan_queued_at = now() - interval '11 minutes' where blob_id = $1`,
      [fresh],
    );
    expect((await admin(['drive', 'scan-status', '--check'])).code).toBe(1);
    await q(`delete from drive.blobs where tenant_id = $1`, [t]);
    expect((await admin(['drive', 'scan-status', '--check'])).code).toBe(0);
  });
});

describe('admin drive usage', () => {
  const usage = async (...args: string[]) => admin(['drive', 'usage', ...args]);
  const count = (t: string, daysAgo: number, counts: number[]) =>
    q(
      `insert into drive.daily_stats (tenant_id, day, downloads, previews_image, previews_pdf, previews_text)
       values ($1, (now() at time zone 'utc')::date - $2::int, $3, $4, $5, $6)`,
      [t, daysAgo, ...counts],
    );

  it('additionne les tenants par jour, sur la période demandée', async () => {
    const empty = await usage();
    expect([empty.code, empty.out]).toEqual([0, ['28 jours : aucune consultation']]);

    const [a, b] = [await tenant(), await tenant()];
    await count(a, 0, [1, 2, 3, 0]);
    await count(b, 0, [1, 1, 0, 0]);
    await count(a, 6, [0, 0, 2, 1]);
    await count(a, 7, [3, 0, 0, 0]);
    await count(a, 28, [100, 0, 0, 0]);

    const week = await usage('--days', '7');
    const days = week.out.slice(0, -1).map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(days.map((d) => [d.previewsImage, d.previewsPdf, d.downloads])).toEqual([
      [0, 2, 0],
      [3, 3, 2],
    ]);
    expect(days[1]?.day).toBe(new Date().toISOString().slice(0, 10));
    expect(week.out.at(-1)).toBe(
      '7 jours : 9 aperçus (3 images, 5 PDF, 1 textes) sur 2 jours, 2 téléchargements tous formats ; ' +
        'visionneuse : au moins 81 % des consultations',
    );
    expect((await usage()).out.at(-1)).toContain('5 téléchargements tous formats');
    expect(week.all).not.toContain(a);
  });

  it.each([['0'], ['367'], ['7.5'], ['abc'], ['']])('refuse --days %s', async (days) => {
    expect((await usage('--days', days)).code).toBe(1);
  });

  it('ne prend que --days, et --days ne vaut que pour elle', async () => {
    expect((await usage('--check')).code).toBe(1);
    expect((await admin(['drive', 'scan-status', '--days', '7'])).code).toBe(1);
    const id = newId();
    const rescan = ['drive', 'rescan', '--tenant', id, '--blob', id, '--days', '7'];
    expect((await admin(rescan)).all).toContain('--days');
  });
});

describe('admin health', () => {
  const clear = async () => {
    await q(`delete from drive.outbox`);
    await q(`delete from drive.nodes`);
    await q(`delete from drive.blobs`);
  };

  it('0 et rien à signaler quand tout va bien', async () => {
    await clear();
    const result = await admin(['health']);
    expect(result.code).toBe(0);
    expect(result.err).toEqual([]);
  });

  it('1 pour un événement dans la file des échecs, une ligne, sans donnée', async () => {
    await clear();
    await q(
      `insert into drive.outbox (tenant_id, type, payload, attempts, failed_at, last_error)
       values ($1, 'drive.blob.stored', '{"secret":"contenu-secret"}', 10, now(), 'Error')`,
      [newId()],
    );
    const result = await admin(['health']);
    expect(result.code).toBe(1);
    expect(result.err).toHaveLength(1);
    expect(result.all).toMatch(/drive/);
    expect(result.all).not.toContain('contenu-secret');
    await clear();
  });

  it('1 pour un pending de 11 min, 0 à 9 min', async () => {
    await clear();
    const t = await tenant();
    const [id] = await legacyBlobs(t, 1);
    await q(
      `update drive.blobs set scan_queued_at = now() - interval '9 minutes' where blob_id = $1`,
      [id],
    );
    expect((await admin(['health'])).code).toBe(0);
    await q(
      `update drive.blobs set scan_queued_at = now() - interval '11 minutes' where blob_id = $1`,
      [id],
    );
    const result = await admin(['health']);
    expect(result.code).toBe(1);
    expect(result.err).toHaveLength(1);
    await clear();
  });

  it('1 pour un contenu inséré sans événement (chemin oublié) une fois ses 10 minutes écoulées', async () => {
    await clear();
    const t = await tenant();
    const [id] = await legacyBlobs(t, 1);
    await q(`update drive.blobs set created_at = now() - interval '9 minutes' where blob_id = $1`, [
      id,
    ]);
    expect((await admin(['health'])).code).toBe(0);
    await q(
      `update drive.blobs set created_at = now() - interval '11 minutes' where blob_id = $1`,
      [id],
    );
    expect((await admin(['health'])).code).toBe(1);
    await clear();
  });

  it('un rescan demandé depuis plus de 10 min et sans verdict de la nouvelle génération alerte aussi', async () => {
    await clear();
    const t = await tenant();
    const id = await verdictBlob(t, 'clean');
    await q(
      `update drive.blobs set scan_seq = 2, scan_queued_at = now() - interval '11 minutes' where blob_id = $1`,
      [id],
    );
    expect((await admin(['health'])).code).toBe(1);
    await q(`update drive.blobs set scanned_seq = 2 where blob_id = $1`, [id]);
    expect((await admin(['health'])).code).toBe(0);
    await clear();
  });

  it('une configuration manquante est un échec, pas un « tout va bien »', async () => {
    const result = await admin(['health'], { NEWGATE_PG_BACKUP_URL: '' });
    expect(result.code).toBe(1);
  });
});
