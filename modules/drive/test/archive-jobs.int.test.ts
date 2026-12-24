// Compresser, extraire et protéger dans Fichiers (D-113, D-114) : droits, antivirus, quota, tout ou rien.
import { newId, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  type ArchiveJob,
  type BlobStorage,
  type DriveActor,
  type DriveApi,
  NotFoundError,
  ScanBlockedError,
  TooManyJobsError,
} from '../src/index.ts';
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
const leftovers = async (t: TenantId) => {
  const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
    'select count(*)::int as n from drive.uploads where tenant_id = $1',
    [t],
  );
  return rows[0]?.n;
};
/** Le stockage réel, dont l'écriture passe d'abord par `before`. */
const slowPut = (before: () => Promise<void>): DriveApi => {
  const put: BlobStorage['put'] = async (...args) => {
    await before();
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
    f.drive.cancelArchiveJob(t, actor, job.jobId);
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

  it('leaves nothing behind when it is cancelled half way', async () => {
    const { t, actor, root, zip } = await setup({ a: 'un', b: 'deux', c: 'trois' });
    let writes = 0;
    const drive = slowPut(async () => {
      writes += 1;
      if (writes === 2) {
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
    const { rows } = await f.mdb.env.superuser.query<{ n: number }>(
      `select coalesce(sum(jsonb_array_length(payload->'blobIds')), 0)::int as n
         from drive.outbox where type = 'drive.blobs.discarded' and tenant_id = $1`,
      [t],
    );
    expect(rows[0]?.n).toBe(3);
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
