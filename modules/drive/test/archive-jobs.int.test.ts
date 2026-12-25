// Compresser, extraire et protéger dans Fichiers (D-113, D-114) : droits, antivirus, quota, tout ou rien.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { newId, type TenantId } from '@newgate/platform';
import { PDFDocument } from '@cantoo/pdf-lib';
import officeCrypto from 'officecrypto-tool';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type ArchiveJob,
  type BlobStorage,
  type DriveActor,
  type DriveApi,
  FileTooLargeError,
  InvalidNameError,
  NotFoundError,
  NotProtectableError,
  ScanBlockedError,
  TooManyJobsError,
  TooManyNodesError,
} from '../src/index.ts';
import { BlobNotFoundError } from '../src/infra/s3/blob-storage.ts';
import { compressZip } from '../src/infra/zip-writer.ts';
import {
  blobIdOf,
  type DriveFixture,
  MIB,
  readAll,
  setVerdict,
  startDriveFixture,
  uploadClean,
  uploadFile,
} from './support.ts';

let f: DriveFixture;
beforeAll(async () => {
  f = await startDriveFixture();
});
afterAll(async () => {
  await f.drive.closeArchiveJobs();
  await f.close();
});

const zipOf = async (files: Record<string, string>, password?: string) =>
  readAll(
    compressZip(
      async function* () {
        for (const [path, content] of Object.entries(files)) {
          const bytes = new TextEncoder().encode(content);
          const entry = { path, modifiedAt: new Date() };
          yield await Promise.resolve(
            path.endsWith('/')
              ? { ...entry, path: path.slice(0, -1) }
              : { ...entry, body: new Blob([bytes]).stream(), size: bytes.length },
          );
        }
      },
      password === undefined ? {} : { password },
    ),
  );

async function finished(t: TenantId, actor: DriveActor, jobId: string, drive: DriveApi = f.drive) {
  let job: ArchiveJob | undefined;
  await expect
    .poll(
      () => {
        job = drive.listArchiveJobs(t, actor).find((j) => j.jobId === jobId);
        return job?.state;
      },
      { timeout: 15_000, interval: 20 },
    )
    .toMatch(/done|failed|cancelled/);
  if (job === undefined) throw new Error('travail introuvable');
  return job;
}
/** Tout ce que contient un dossier : chemin → identifiant. */
async function tree(t: TenantId, actor: DriveActor, parentId: string, at = '') {
  const found = new Map<string, string>();
  const { items } = await f.drive.listChildren(t, actor, parentId, { limit: 100 });
  for (const n of items) {
    found.set(`${at}${n.name}${n.kind === 'folder' ? '/' : ''}`, n.nodeId);
    if (n.kind !== 'folder') continue;
    for (const [k, v] of await tree(t, actor, n.nodeId, `${at}${n.name}/`)) found.set(k, v);
  }
  return found;
}
const read = async (t: TenantId, actor: DriveActor, nodeId: string) => {
  const { url } = await f.drive.issueDownload(t, actor, nodeId);
  const res = await f.drive.openDownload(url.replace('/api/v1/drive/downloads/', ''), {});
  return readAll(res?.body ?? null);
};
const setup = async (files: Record<string, string>, password?: string) => {
  const { t, actor, root } = await f.tenant();
  const zip = await uploadClean(f, t, actor, root, 'Mes photos.zip', await zipOf(files, password));
  return { t, actor, root, zip };
};
const usage = (t: TenantId) => f.drive.getUsage(t);
/** Contenus dont l'effacement attend le worker, 48 h. */
const discarded = async (t: TenantId) => {
  const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
    `select coalesce(sum(jsonb_array_length(payload->'blobIds')), 0)::int as n
       from drive.outbox where type = 'drive.blobs.discarded' and tenant_id = $1`,
    [t],
  );
  return rows[0]?.n;
};
/** Ce fichier prend le contenu d'un autre, comme après un enregistrement. */
const giveContent = (t: TenantId, from: string, to: string) =>
  f.mdb.env.superuser.query(
    `update drive.nodes n set blob_id = o.blob_id, size_bytes = o.size_bytes
       from drive.nodes o where n.tenant_id = $1 and n.node_id = $3 and o.node_id = $2`,
    [t, from, to],
  );
const leftovers = async (t: TenantId) => {
  const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
    'select count(*)::int as n from drive.uploads where tenant_id = $1',
    [t],
  );
  return rows[0]?.n;
};
/** Le stockage réel, dont l'écriture passe d'abord par `before`. */
const slowPut = (before: (key: string) => Promise<void>): DriveApi => {
  const put: BlobStorage['put'] = async (...args) => {
    await before(args[0]);
    return f.storage.put(...args);
  };
  return f.makeDrive(1024 * MIB, undefined, { ...f.storage, put });
};

describe('extract', () => {
  it('creates a new folder next to the archive, each content waiting for its own scan', async () => {
    const { t, actor, root, zip } = await setup({ 'été/a.txt': 'un', 'été/vide/': '', b: 'deux' });
    const before = await usage(t);
    const started = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    expect(started).toMatchObject({
      kind: 'extract',
      name: 'Mes photos',
      sourceId: zip.nodeId,
      sourceName: 'Mes photos.zip',
      originalsTrashed: null,
    });
    const job = await finished(t, actor, started.jobId);
    expect(job).toMatchObject({ state: 'done', error: null, skippedCount: 0, doneBytes: 6 });
    const all = await tree(t, actor, root);
    expect([...all.keys()].sort()).toEqual([
      'Mes photos.zip',
      'Mes photos/',
      'Mes photos/b',
      'Mes photos/été/',
      'Mes photos/été/a.txt',
      'Mes photos/été/vide/',
    ]);
    expect(job.resultId).toBe(all.get('Mes photos/'));
    const a = await f.drive.getNode(t, actor, all.get('Mes photos/été/a.txt') ?? '');
    expect(a.scan).toMatchObject({ status: 'pending', mine: true });
    expect((await read(t, actor, a.nodeId)).toString()).toBe('un');
    const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
      `select count(*)::int as n from drive.outbox
        where type = 'drive.blob.stored' and payload->>'blobId' = $1`,
      [await blobIdOf(f, t, a.nodeId)],
    );
    expect(rows[0]?.n).toBe(1);
    expect(await usage(t)).toMatchObject({ usedBytes: before.usedBytes + 6, reservedBytes: 0 });
    expect(await leftovers(t)).toBe(0);
    // Fini, il se retire de la liste ; ce qu'il a créé reste.
    // L'annuler trop tard ne le retire pas, et dit ce qu'il en est.
    expect(f.drive.cancelArchiveJob(t, actor, job.jobId)).toMatchObject({ state: 'done' });
    f.drive.dismissArchiveJob(t, actor, job.jobId);
    expect(f.drive.listArchiveJobs(t, actor)).toEqual([]);
    expect((await tree(t, actor, root)).size).toBe(6);
  });

  it('never writes over anything: the folder is suffixed', async () => {
    const { t, actor, root, zip } = await setup({ a: 'x' });
    await f.drive.createFolder(t, actor, root, 'mes PHOTOS');
    const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    await finished(t, actor, jobId);
    expect([...(await tree(t, actor, root)).keys()]).toContain('Mes photos (2)/a');
  });

  it('asks for the password of an encrypted archive, by its depositor and without a release', async () => {
    const { t, actor, root, zip } = await setup({ 'a.txt': 'secret' }, 'le bon mot de passe');
    await setVerdict(f, t, await blobIdOf(f, t, zip.nodeId), {
      status: 'unscannable',
      reason: 'encrypted',
    });
    const run = async (password?: string) => {
      const opts = password === undefined ? {} : { password };
      const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, opts);
      return finished(t, actor, jobId);
    };
    expect(await run()).toMatchObject({ state: 'failed', error: 'password-required' });
    expect(await run('un autre')).toMatchObject({ state: 'failed', error: 'wrong-password' });
    expect((await tree(t, actor, root)).size).toBe(1);
    expect(await run('le bon mot de passe')).toMatchObject({ state: 'done' });
    // Jamais rendu, même à la personne qui l'a donné.
    expect(JSON.stringify(f.drive.listArchiveJobs(t, actor))).not.toContain('le bon mot de passe');
  });

  it.each([
    [{ status: 'pending' }],
    [{ status: 'infected', signature: 'Eicar' }],
    [{ status: 'unscannable', reason: 'bomb' }],
    [{ status: 'unscannable', reason: 'limits' }],
  ] as const)('refuses an archive the antivirus did not accept: %o', async (verdict) => {
    const { t, actor, zip } = await setup({ a: 'x' });
    await setVerdict(f, t, await blobIdOf(f, t, zip.nodeId), verdict);
    await expect(f.drive.startExtraction(t, actor, zip.nodeId, {})).rejects.toBeInstanceOf(
      ScanBlockedError,
    );
  });

  it('is 404 for someone else, in the tenant or not, and their jobs stay unseen', async () => {
    const { t, actor, zip } = await setup({ a: 'x' });
    const stranger = { userId: newId() };
    const other = await f.tenant();
    await expect(f.drive.startExtraction(t, stranger, zip.nodeId, {})).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      f.drive.startExtraction(other.t, other.actor, zip.nodeId, {}),
    ).rejects.toBeInstanceOf(NotFoundError);
    const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    expect(f.drive.listArchiveJobs(t, stranger)).toEqual([]);
    expect(f.drive.listArchiveJobs(other.t, actor)).toEqual([]);
    expect(() => {
      f.drive.cancelArchiveJob(t, stranger, jobId);
    }).toThrow(NotFoundError);
    await finished(t, actor, jobId);
  });

  it('refuses what is not a ZIP, and an archive that leaves its folder', async () => {
    const { t, actor, root } = await f.tenant();
    const bad = await uploadClean(f, t, actor, root, 'a.zip', Buffer.from('pas un zip'));
    const escape = await uploadClean(f, t, actor, root, 'b.zip', await zipOf({ '../x': 'x' }));
    for (const [node, error] of [
      [bad, 'broken-archive'],
      [escape, 'unsafe-archive'],
    ] as const) {
      const { jobId } = await f.drive.startExtraction(t, actor, node.nodeId, {});
      expect(await finished(t, actor, jobId)).toMatchObject({ state: 'failed', error });
    }
    expect((await tree(t, actor, root)).size).toBe(2);
  });

  it('refuses before writing when the content does not fit, and gives the space back', async () => {
    const { t, actor, root } = await f.tenant({ storageGb: 1 / 1024 });
    const zip = await uploadClean(
      f,
      t,
      actor,
      root,
      'a.zip',
      await zipOf({ a: 'x'.repeat(2 * MIB) }),
    );
    const put = vi.spyOn(f.storage, 'put');
    const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId)).toMatchObject({ error: 'quota-exceeded' });
    expect(put).not.toHaveBeenCalled();
    put.mockRestore();
    expect((await usage(t)).reservedBytes).toBe(0);
  });

  it('refuses before writing past the daily volume or the number of items (D-119)', async () => {
    const files = { a: 'x'.repeat(2 * MIB), 'b/c': 'y' };
    for (const [entitlements, error] of [
      [{ uploadGbPerDay: 1 / 1024 }, 'daily-upload-limit'],
      // L'archive, le dossier créé, `a`, `b` et `c`.
      [{ maxNodes: 4 }, 'too-many-items'],
    ] as const) {
      const { t, actor, root } = await f.tenant(entitlements);
      const zip = await uploadClean(f, t, actor, root, 'a.zip', await zipOf(files));
      const put = vi.spyOn(f.storage, 'put');
      const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
      expect(await finished(t, actor, jobId)).toMatchObject({ error });
      expect(put).not.toHaveBeenCalled();
      put.mockRestore();
      expect((await usage(t)).reservedBytes).toBe(0);
    }
    const { t, actor, root } = await f.tenant({ maxNodes: 5 });
    const zip = await uploadClean(f, t, actor, root, 'a.zip', await zipOf(files));
    const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId)).toMatchObject({ state: 'done' });
    await expect(f.drive.createFolder(t, actor, root, 'z')).rejects.toBeInstanceOf(
      TooManyNodesError,
    );
  });

  it('leaves nothing behind when it is cancelled half way', async () => {
    const { t, actor, root, zip } = await setup({ a: 'un', b: 'deux', c: 'trois' });
    const keys: string[] = [];
    const drive = slowPut(async (key) => {
      keys.push(key);
      if (keys.length === 2) {
        const job = drive.listArchiveJobs(t, actor)[0];
        drive.cancelArchiveJob(t, actor, job?.jobId ?? '');
      }
      await Promise.resolve();
    });
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId, drive)).toMatchObject({
      state: 'cancelled',
      resultId: null,
    });
    expect((await tree(t, actor, root)).size).toBe(1);
    expect((await usage(t)).reservedBytes).toBe(0);
    expect(await leftovers(t)).toBe(0);
    // Effacé tout de suite : en attendre 48 h laisserait remplir le disque hors quota.
    expect(await discarded(t)).toBe(0);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      await expect(f.storage.get(key)).rejects.toBeInstanceOf(BlobNotFoundError);
    }
  });

  it('leaves to the worker what the storage does not erase', async () => {
    const { t, actor, zip } = await setup({ a: 'un', b: 'deux' });
    const drive = f.makeDrive(1024 * MIB, undefined, {
      ...f.storage,
      put: () => Promise.reject(new Error('panne')),
      delete: () => Promise.reject(new Error('panne')),
    });
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId, drive)).toMatchObject({ error: 'failed' });
    expect(await discarded(t)).toBe(1);
    expect((await usage(t)).reservedBytes).toBe(0);
  });

  it('keeps little in memory: shortened paths, ten finished jobs', async () => {
    const { t, actor, zip } = await setup({ [`${'d'.repeat(5_000)}/fin.txt`]: 'x', b: 'y' });
    let last: ArchiveJob | undefined;
    for (let i = 0; i < 12; i += 1) {
      const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
      last = await finished(t, actor, jobId);
    }
    expect(last).toMatchObject({ state: 'done', skippedCount: 1 });
    expect(last?.skipped[0]?.path).toHaveLength(300);
    expect(last?.skipped[0]?.path).toMatch(/^….*\/fin\.txt$/);
    const kept = f.drive.listArchiveJobs(t, actor);
    expect(kept).toHaveLength(10);
    expect(kept[0]?.jobId).toBe(last?.jobId);
  });

  it('gives its folder a plain name when the one of the archive is refused', async () => {
    const { t, actor, root } = await f.tenant();
    const zip = await uploadClean(f, t, actor, root, 'COM1 .zip', await zipOf({ a: 'x' }));
    const { jobId } = await f.drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId)).toMatchObject({ state: 'done', name: 'Archive' });
  });

  it('says so when its folder is deleted for good while the archive is read', async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Dossier');
    const zip = await uploadClean(f, t, actor, folder.nodeId, 'a.zip', await zipOf({ a: 'x' }));
    let first = true;
    const drive = f.makeDrive(1024 * MIB, undefined, {
      ...f.storage,
      get: async (...args) => {
        if (first) {
          first = false;
          await f.drive.trash(t, actor, folder.nodeId);
          await f.drive.emptyTrash(t, actor);
        }
        return f.storage.get(...args);
      },
    });
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId, drive)).toMatchObject({ error: 'not-found' });
  });

  it('never goes below 64 levels, even if its folder moves down meanwhile', async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Dossier');
    const deep = Array.from({ length: 58 }, () => 'd').join('/');
    const bottom = (await f.drive.ensureFolders(t, actor, root, [deep]))[deep] ?? '';
    const content = await zipOf({ 'a/b/c/d/e/f.txt': 'x', g: 'y' });
    const zip = await uploadClean(f, t, actor, folder.nodeId, 'a.zip', content);
    let moved = false;
    const drive = slowPut(async () => {
      if (!moved) await f.drive.updateNode(t, actor, folder.nodeId, { parentId: bottom });
      moved = true;
    });
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId, drive)).toMatchObject({ error: 'depth-limit' });
  });

  it.each([
    ['the archive is trashed', (t: TenantId, a: DriveActor, id: string) => f.drive.trash(t, a, id)],
    [
      'the account is disabled',
      (_: TenantId, a: DriveActor) => Promise.resolve(void f.disabled.add(a.userId)),
    ],
  ])('shows nothing if %s in the meantime', async (_, act) => {
    const { t, actor, root, zip } = await setup({ a: 'un' });
    const drive = slowPut(() => act(t, actor, zip.nodeId));
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    expect(await finished(t, actor, jobId, drive)).toMatchObject({
      state: 'failed',
      error: 'not-found',
    });
    f.disabled.delete(actor.userId);
    expect([...(await tree(t, actor, root)).keys()]).not.toContain('Mes photos/');
    expect((await usage(t)).reservedBytes).toBe(0);
  });

  it('runs one job at a time for a person, and refuses a sixth', async () => {
    const { t, actor, zip } = await setup({ a: 'x' });
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const drive = slowPut(() => gate);
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push((await drive.startExtraction(t, actor, zip.nodeId, {})).jobId);
    }
    const states = () => drive.listArchiveJobs(t, actor).map((j) => j.state);
    expect(states().sort()).toEqual(['queued', 'queued', 'queued', 'queued', 'running']);
    await expect(drive.startExtraction(t, actor, zip.nodeId, {})).rejects.toBeInstanceOf(
      TooManyJobsError,
    );
    open();
    for (const id of ids) expect((await finished(t, actor, id, drive)).state).toBe('done');
  });

  it('stops its jobs when the server stops', async () => {
    const { t, actor, zip } = await setup({ a: 'x' });
    const drive = slowPut(() => new Promise((resolve) => setTimeout(resolve, 200)));
    const { jobId } = await drive.startExtraction(t, actor, zip.nodeId, {});
    await drive.closeArchiveJobs();
    expect(drive.listArchiveJobs(t, actor).find((j) => j.jobId === jobId)?.state).toBe('cancelled');
    expect((await usage(t)).reservedBytes).toBe(0);
  });
});

describe('compress', () => {
  const project = async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Projet');
    const add = (name: string, content: string) =>
      uploadClean(f, t, actor, folder.nodeId, name, Buffer.from(content));
    const a = await add('a.txt', 'a'.repeat(100_000));
    const b = await add('b.txt', 'secret');
    return { t, actor, root, folder, a, b };
  };

  it('creates an archive next to what was chosen, that can be extracted again', async () => {
    const { t, actor, root, folder } = await project();
    const { jobId } = await f.drive.startCompression(t, actor, { nodeIds: [folder.nodeId] });
    const job = await finished(t, actor, jobId);
    expect(job).toMatchObject({ state: 'done', name: 'Projet.zip', skippedCount: 0 });
    const zip = await f.drive.getNode(t, actor, job.resultId ?? '');
    expect(zip).toMatchObject({ name: 'Projet.zip', parentId: root, scan: { status: 'pending' } });
    expect(zip.sizeBytes).toBeLessThan(5_000);
    expect(await usage(t)).toMatchObject({ usedBytes: 100_006 + zip.sizeBytes, reservedBytes: 0 });
    await setVerdict(f, t, await blobIdOf(f, t, zip.nodeId), { status: 'clean' });
    await finished(t, actor, (await f.drive.startExtraction(t, actor, zip.nodeId, {})).jobId);
    const all = await tree(t, actor, root);
    expect((await read(t, actor, all.get('Projet (2)/b.txt') ?? '')).toString()).toBe('secret');
  });

  it('leaves out what is not clean, and names it', async () => {
    const { t, actor, folder, b } = await project();
    await uploadFile(f.drive, t, actor, folder.nodeId, 'neuf.txt', Buffer.from('x'));
    await setVerdict(f, t, await blobIdOf(f, t, b.nodeId), { status: 'infected', signature: 'E' });
    const { jobId } = await f.drive.startCompression(t, actor, { nodeIds: [folder.nodeId] });
    const job = await finished(t, actor, jobId);
    expect(job).toMatchObject({ state: 'done', skippedCount: 2 });
    expect(job.skipped).toEqual([
      { path: 'Projet/b.txt', reason: 'file-infected' },
      { path: 'Projet/neuf.txt', reason: 'scan-pending' },
    ]);
  });

  it('creates nothing when nothing can go in', async () => {
    const { t, actor, root } = await f.tenant();
    const file = await uploadFile(f.drive, t, actor, root, 'neuf.txt', Buffer.from('x'));
    const { jobId } = await f.drive.startCompression(t, actor, { nodeIds: [file.nodeId] });
    expect(await finished(t, actor, jobId)).toMatchObject({
      state: 'failed',
      error: 'nothing-left',
    });
    expect((await tree(t, actor, root)).size).toBe(1);
    expect((await usage(t)).reservedBytes).toBe(0);
  });

  it('protects with a password: encrypted, and open to its creator without a release', async () => {
    const { t, actor, folder, b } = await project();
    const { jobId } = await f.drive.startCompression(t, actor, {
      nodeIds: [b.nodeId],
      password: 'un long mot de passe',
    });
    const job = await finished(t, actor, jobId);
    expect(job.name).toBe('b.txt.zip');
    const zipId = job.resultId ?? '';
    await setVerdict(f, t, await blobIdOf(f, t, zipId), {
      status: 'unscannable',
      reason: 'encrypted',
    });
    const zip = await f.drive.getNode(t, actor, zipId);
    const seen = { status: 'unscannable', reason: 'protected', released: true, mine: true };
    expect(zip).toMatchObject({ parentId: folder.nodeId, scan: seen });
    expect(await f.drive.listVersions(t, actor, zipId)).toMatchObject([{ scan: seen }]);
    const bytes = await read(t, actor, zipId);
    expect(bytes.includes('secret')).toBe(false);
    // L'original reste.
    expect((await read(t, actor, b.nodeId)).toString()).toBe('secret');
  });

  it('moves the originals to the trash when asked, only if all of them went in', async () => {
    const { t, actor, root, folder, a, b } = await project();
    await setVerdict(f, t, await blobIdOf(f, t, b.nodeId), { status: 'pending' });
    const run = async (nodeId: string) => {
      const { jobId } = await f.drive.startCompression(t, actor, {
        nodeIds: [nodeId],
        password: 'un long mot de passe',
        trashOriginals: true,
      });
      return finished(t, actor, jobId);
    };
    expect(await run(folder.nodeId)).toMatchObject({ state: 'done', originalsTrashed: false });
    expect((await tree(t, actor, root)).has('Projet/')).toBe(true);
    expect(await run(a.nodeId)).toMatchObject({ state: 'done', originalsTrashed: true });
    const names = [...(await tree(t, actor, root)).keys()];
    expect(names).toContain('Projet/a.txt.zip');
    expect(names).not.toContain('Projet/a.txt');
  });

  it.each([
    [
      'a file is added to the folder',
      async (p: Awaited<ReturnType<typeof project>>) => {
        await uploadFile(f.drive, p.t, p.actor, p.folder.nodeId, 'nouveau.txt', Buffer.from('n'));
      },
    ],
    [
      'a content already read is replaced',
      async (p: Awaited<ReturnType<typeof project>>) => {
        const other = await uploadClean(f, p.t, p.actor, p.root, 'autre.txt', Buffer.from('v2'));
        await giveContent(p.t, other.nodeId, p.a.nodeId);
      },
    ],
  ])('keeps the original when %s meanwhile', async (_, change) => {
    const p = await project();
    // Une fois l'archive écrite : rien de ce qui change alors n'y est.
    const put: BlobStorage['put'] = async (...args) => {
      const stored = await f.storage.put(...args);
      await change(p);
      return stored;
    };
    const drive = f.makeDrive(1024 * MIB, undefined, { ...f.storage, put });
    const { jobId } = await drive.startCompression(p.t, p.actor, {
      nodeIds: [p.folder.nodeId],
      trashOriginals: true,
    });
    expect(await finished(p.t, p.actor, jobId, drive)).toMatchObject({
      state: 'done',
      originalsTrashed: false,
    });
    expect((await tree(p.t, p.actor, p.root)).has('Projet/')).toBe(true);
  });

  it('stops moving the originals to the trash once cancelled', async () => {
    const { t, actor, root } = await f.tenant();
    const nodeIds: string[] = [];
    for (let i = 0; i < 8; i += 1) {
      const name = `${String(i)}.txt`;
      nodeIds.push((await uploadClean(f, t, actor, root, name, Buffer.from('x'))).nodeId);
    }
    const { jobId } = await f.drive.startCompression(t, actor, { nodeIds, trashOriginals: true });
    await vi.waitFor(
      () => {
        expect(f.drive.listArchiveJobs(t, actor)[0]?.resultId).not.toBeNull();
      },
      { timeout: 10_000, interval: 1 },
    );
    f.drive.cancelArchiveJob(t, actor, jobId);
    // L'archive existe : le travail a réussi, et dit que des originaux restent.
    expect(await finished(t, actor, jobId)).toMatchObject({
      state: 'done',
      originalsTrashed: false,
    });
    expect((await tree(t, actor, root)).size).toBeGreaterThan(1);
  });

  it('leaves nothing behind when it is cancelled', async () => {
    const { t, actor, root, folder } = await project();
    const drive = slowPut(() => {
      const job = drive.listArchiveJobs(t, actor)[0];
      drive.cancelArchiveJob(t, actor, job?.jobId ?? '');
      return Promise.resolve();
    });
    const { jobId } = await drive.startCompression(t, actor, { nodeIds: [folder.nodeId] });
    expect(await finished(t, actor, jobId, drive)).toMatchObject({ state: 'cancelled' });
    expect((await usage(t)).reservedBytes).toBe(0);
    expect(await leftovers(t)).toBe(0);
    expect([...(await tree(t, actor, root)).keys()]).not.toContain('Projet.zip');
  });

  it('says that a content grew meanwhile, not that it is too large', async () => {
    const { t, actor, root, b } = await project();
    const other = await uploadClean(f, t, actor, root, 'gros.bin', randomBytes(50_000));
    const drive = slowPut(async () => {
      await giveContent(t, other.nodeId, b.nodeId);
    });
    const { jobId } = await drive.startCompression(t, actor, { nodeIds: [b.nodeId] });
    expect(await finished(t, actor, jobId, drive)).toMatchObject({ error: 'changed' });
  });

  it('is 404 as a whole when one element belongs to someone else', async () => {
    const { t, actor, a } = await project();
    await expect(
      f.drive.startCompression(t, actor, { nodeIds: [a.nodeId, newId()] }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      f.drive.startCompression(t, { userId: newId() }, { nodeIds: [a.nodeId] }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('fails when the archive passes the size of a file', async () => {
    const { t, actor, root } = await f.tenant();
    const small = f.makeDrive(1_000);
    const noise = Buffer.from(Array.from({ length: 900 }, (_, i) => (i * 7919) % 251));
    const one = await uploadClean(f, t, actor, root, 'a.jpg', noise);
    const two = await uploadClean(f, t, actor, root, 'b.jpg', noise);
    const { jobId } = await small.startCompression(t, actor, { nodeIds: [one.nodeId, two.nodeId] });
    expect(await finished(t, actor, jobId, small)).toMatchObject({ error: 'file-too-large' });
    expect((await usage(t)).reservedBytes).toBe(0);
  });
});

describe('a password inside the document itself (D-115)', () => {
  const PASSWORD = 'un long mot de passe';
  const setupDocument = async () => {
    const { t, actor, root } = await f.tenant();
    const bytes = await readFile(new URL('../src/office/templates/blank.docx', import.meta.url));
    const node = await uploadClean(f, t, actor, root, 'Contrat.docx', bytes);
    return { t, actor, root, bytes, node };
  };
  const NAME = 'Contrat (protégé).docx';
  const protect = async (
    s: Awaited<ReturnType<typeof setupDocument>>,
    opts: { trashOriginal?: boolean } = {},
    drive = f.drive,
  ) => {
    const { jobId } = await drive.startProtection(s.t, s.actor, s.node.nodeId, {
      password: PASSWORD,
      name: NAME,
      ...opts,
    });
    return finished(s.t, s.actor, jobId, drive);
  };

  it('creates a protected copy next to the original, then a plain one again', async () => {
    const s = await setupDocument();
    const { t, actor, root, bytes, node } = s;
    const before = await usage(t);
    const job = await protect(s);
    expect(job).toMatchObject({
      kind: 'protect',
      state: 'done',
      name: NAME,
      sourceId: node.nodeId,
      sourceName: 'Contrat.docx',
      parentId: root,
      originalsTrashed: null,
    });
    const lockedId = job.resultId ?? '';
    const locked = await read(t, actor, lockedId);
    expect(officeCrypto.isEncrypted(locked)).toBe(true);
    expect((await read(t, actor, node.nodeId)).equals(bytes)).toBe(true);
    expect(await usage(t)).toMatchObject({
      usedBytes: before.usedBytes + locked.length,
      reservedBytes: 0,
    });
    expect(await leftovers(t)).toBe(0);
    expect((await f.drive.getNode(t, actor, lockedId)).scan).toMatchObject({ status: 'pending' });
    await setVerdict(f, t, await blobIdOf(f, t, lockedId), { status: 'clean' });

    const remove = async (password: string) => {
      const { jobId } = await f.drive.startUnprotection(t, actor, lockedId, {
        password,
        name: 'Contrat.docx',
      });
      return finished(t, actor, jobId);
    };
    expect(await remove('faux')).toMatchObject({
      kind: 'unprotect',
      state: 'failed',
      error: 'wrong-password',
    });
    const plain = await remove(PASSWORD);
    expect(plain).toMatchObject({ state: 'done', name: 'Contrat (2).docx' });
    expect((await read(t, actor, plain.resultId ?? '')).equals(bytes)).toBe(true);
    // Un contenu neuf : analysé comme tout envoi.
    const copy = await f.drive.getNode(t, actor, plain.resultId ?? '');
    expect(copy.scan).toMatchObject({ status: 'pending' });
    expect(JSON.stringify(f.drive.listArchiveJobs(t, actor))).not.toContain(PASSWORD);
  });

  it('moves the original to the trash when asked, unless it changed meanwhile', async () => {
    const s = await setupDocument();
    expect(await protect(s, { trashOriginal: true })).toMatchObject({ originalsTrashed: true });
    expect([...(await tree(s.t, s.actor, s.root)).keys()]).toEqual([NAME]);

    const other = await setupDocument();
    const next = await uploadClean(f, other.t, other.actor, other.root, 'v2', randomBytes(10));
    const put: BlobStorage['put'] = async (...args) => {
      const stored = await f.storage.put(...args);
      await giveContent(other.t, next.nodeId, other.node.nodeId);
      return stored;
    };
    const drive = f.makeDrive(1024 * MIB, undefined, { ...f.storage, put });
    expect(await protect(other, { trashOriginal: true }, drive)).toMatchObject({
      state: 'done',
      originalsTrashed: false,
    });
  });

  it('refuses another format, a file too large to be read at once, and another extension', async () => {
    const { t, actor, root, node } = await setupDocument();
    const text = await uploadClean(f, t, actor, root, 'a.txt', Buffer.from('x'));
    const start = (nodeId: string, name: string) =>
      f.drive.startProtection(t, actor, nodeId, { password: PASSWORD, name });
    await expect(start(text.nodeId, 'b.txt')).rejects.toBeInstanceOf(NotProtectableError);
    await expect(start(node.nodeId, 'b.exe')).rejects.toBeInstanceOf(InvalidNameError);
    await f.mdb.env.superuser.query('update drive.nodes set size_bytes = $2 where node_id = $1', [
      node.nodeId,
      25 * MIB + 1,
    ]);
    await expect(start(node.nodeId, NAME)).rejects.toBeInstanceOf(FileTooLargeError);
    // Chiffrée, une copie est un peu plus grosse que l'original : NewGate rouvre les siennes.
    const input = { password: PASSWORD, name: 'c.docx' };
    await expect(f.drive.startUnprotection(t, actor, node.nodeId, input)).resolves.toMatchObject({
      kind: 'unprotect',
    });
  });

  it.each([
    ['cut short by a PDF', 'é'.repeat(64)],
    // `U+0958` compte trois octets, et six une fois normalisé.
    ['too long once normalized', '\u0958'.repeat(40)],
    ['with a line break', 'un long mot\nde passe'],
  ])('refuses a password %s', async (_, password) => {
    const { t, actor, node } = await setupDocument();
    await expect(
      f.drive.startProtection(t, actor, node.nodeId, { password, name: NAME }),
    ).rejects.toThrow();
  });

  it('protects only a clean content, and is 404 for someone else', async () => {
    const { t, actor, node } = await setupDocument();
    const input = { password: PASSWORD, name: NAME };
    const other = await f.tenant();
    for (const [tenant, who] of [
      [t, { userId: newId() }],
      [other.t, other.actor],
    ] as const) {
      await expect(f.drive.startProtection(tenant, who, node.nodeId, input)).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(
        f.drive.startUnprotection(tenant, who, node.nodeId, input),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
    await setVerdict(f, t, await blobIdOf(f, t, node.nodeId), { status: 'pending' });
    await expect(f.drive.startProtection(t, actor, node.nodeId, input)).rejects.toBeInstanceOf(
      ScanBlockedError,
    );
  });

  it('treats one document at a time on the instance, and stops when asked', async () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => (open = resolve));
    const get: BlobStorage['get'] = async (...args) => {
      await gate;
      return f.storage.get(...args);
    };
    const drive = f.makeDrive(1024 * MIB, undefined, { ...f.storage, get });
    const [one, two, three] = [await setupDocument(), await setupDocument(), await setupDocument()];
    const input = { password: PASSWORD, name: NAME };
    const first = await drive.startProtection(one.t, one.actor, one.node.nodeId, input);
    const second = await drive.startProtection(two.t, two.actor, two.node.nodeId, input);
    const zip = await drive.startCompression(three.t, three.actor, {
      nodeIds: [three.node.nodeId],
    });
    const stateOf = (s: typeof one) => drive.listArchiveJobs(s.t, s.actor)[0]?.state;
    expect([one, two, three].map(stateOf)).toEqual(['running', 'queued', 'running']);
    drive.cancelArchiveJob(one.t, one.actor, first.jobId);
    open();
    expect(await finished(one.t, one.actor, first.jobId, drive)).toMatchObject({
      state: 'cancelled',
      resultId: null,
    });
    expect(await finished(two.t, two.actor, second.jobId, drive)).toMatchObject({ state: 'done' });
    expect(await finished(three.t, three.actor, zip.jobId, drive)).toMatchObject({ state: 'done' });
    expect((await usage(one.t)).reservedBytes).toBe(0);
  });

  it('protects a PDF too, and gives it back', async () => {
    const { t, actor, root } = await f.tenant();
    const document = await PDFDocument.create();
    document.addPage();
    const node = await uploadClean(
      f,
      t,
      actor,
      root,
      'a.pdf',
      Buffer.from(await document.save({ useObjectStreams: false })),
    );
    const first = await f.drive.startProtection(t, actor, node.nodeId, {
      password: PASSWORD,
      name: 'b.pdf',
    });
    const locked = (await finished(t, actor, first.jobId)).resultId ?? '';
    expect((await read(t, actor, locked)).includes('/Encrypt')).toBe(true);
    await setVerdict(f, t, await blobIdOf(f, t, locked), { status: 'clean' });
    const input = { password: PASSWORD, name: 'c.pdf' };
    const second = await f.drive.startUnprotection(t, actor, locked, input);
    const plain = (await finished(t, actor, second.jobId)).resultId ?? '';
    expect((await read(t, actor, plain)).includes('/Encrypt')).toBe(false);
  });

  it('gives the space back when the document is not what its name says', async () => {
    const { t, actor, root } = await f.tenant();
    const node = await uploadClean(f, t, actor, root, 'a.pdf', randomBytes(2_000));
    const { jobId } = await f.drive.startProtection(t, actor, node.nodeId, {
      password: PASSWORD,
      name: 'b.pdf',
    });
    expect(await finished(t, actor, jobId)).toMatchObject({ error: 'broken-document' });
    expect((await usage(t)).reservedBytes).toBe(0);
    expect((await tree(t, actor, root)).size).toBe(1);
  });
});
