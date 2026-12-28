// Partage entre membres (1.8, D-122) : ce que chacun peut voir et faire, et ce qu'il ne doit pas apprendre.
import { newId, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDriveModule,
  type DriveActor,
  FileInUseError,
  MAX_SHARES,
  MoveOutOfShareError,
  NotFoundError,
  ScanBlockedError,
  ShareLimitError,
  UnknownSubjectError,
} from '../src/index.ts';
import { BlobNotFoundError } from '../src/infra/s3/blob-storage.ts';
import {
  blobIdOf,
  type DriveFixture,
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
  await f.close();
});

const bytes = Buffer.from('bonjour');
const person = (id: string) => ({ type: 'user', id }) as const;

/**
 * Alice : `secret/projet/{plan.txt, sous/note.txt}`, et `secret/autre.txt`. Bob et Carol, du même espace, n'ont rien.
 */
async function world() {
  const { t, actor: alice, root } = await f.tenant();
  const bob: DriveActor = { userId: newId() };
  const carol: DriveActor = { userId: newId() };
  const secret = await f.drive.createFolder(t, alice, root, 'secret');
  const projet = await f.drive.createFolder(t, alice, secret.nodeId, 'projet');
  const sous = await f.drive.createFolder(t, alice, projet.nodeId, 'sous');
  const plan = await uploadClean(f, t, alice, projet.nodeId, 'plan.txt', bytes);
  const note = await uploadClean(f, t, alice, sous.nodeId, 'note.txt', bytes);
  const autre = await uploadClean(f, t, alice, secret.nodeId, 'autre.txt', bytes);
  return {
    t,
    alice,
    bob,
    carol,
    root,
    secret: secret.nodeId,
    projet: projet.nodeId,
    sous: sous.nodeId,
    plan: plan.nodeId,
    note: note.nodeId,
    autre: autre.nodeId,
  };
}
type World = Awaited<ReturnType<typeof world>>;

const share = (
  w: World,
  nodeId: string,
  who: DriveActor,
  permission: 'viewer' | 'editor' = 'viewer',
) => f.drive.share(w.t, w.alice, nodeId, { subject: person(who.userId), permission });

async function download(t: TenantId, actor: DriveActor, nodeId: string, versionId?: string) {
  const { url } = await f.drive.issueDownload(t, actor, nodeId, versionId);
  const answer = await f.drive.openDownload(url.split('/').at(-1) ?? '', {});
  return answer === null ? null : (await readAll(answer.body)).toString();
}
const hidden = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(NotFoundError);

describe('who may share', () => {
  it('is the owner only, never the root, and only with active members and groups', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    const toCarol = { subject: person(w.carol.userId), permission: 'viewer' } as const;
    await hidden(f.drive.share(w.t, w.bob, w.projet, toCarol));
    await hidden(f.drive.share(w.t, w.bob, w.plan, toCarol));
    await hidden(f.drive.share(w.t, w.carol, w.plan, toCarol));
    await hidden(f.drive.share(w.t, w.alice, w.root, toCarol));
    await hidden(f.drive.share(w.t, w.alice, newId(), toCarol));
    await hidden(f.drive.listShares(w.t, w.bob, w.projet));
    await hidden(f.drive.unshare(w.t, w.bob, w.projet, person(w.bob.userId)));
    const unknown = async (subject: { type: 'user' | 'group'; id: string }) => {
      await expect(
        f.drive.share(w.t, w.alice, w.plan, { subject, permission: 'viewer' }),
      ).rejects.toBeInstanceOf(UnknownSubjectError);
    };
    await unknown(person(w.alice.userId));
    await unknown({ type: 'group', id: newId() });
    f.disabled.add(w.carol.userId);
    await unknown(person(w.carol.userId));
    f.disabled.delete(w.carol.userId);
    // Un autre espace ne trouve rien.
    const other = await f.tenant();
    await hidden(f.drive.share(other.t, other.actor, w.plan, toCarol));
  });

  it('refuses a file the antivirus did not accept, or that NewGate has not read again', async () => {
    const w = await world();
    const blob = await blobIdOf(f, w.t, w.plan);
    const refused = async (refusal: string) => {
      const error: unknown = await share(w, w.plan, w.bob).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ScanBlockedError);
      expect((error as ScanBlockedError).refusal).toBe(refusal);
    };
    await setVerdict(f, w.t, blob, { status: 'pending' });
    await refused('scan-pending');
    await setVerdict(f, w.t, blob, { status: 'infected', signature: 'X' });
    await refused('file-infected');
    await setVerdict(f, w.t, blob, { status: 'unscannable', reason: 'encrypted' });
    await refused('file-unscannable');
    await setVerdict(f, w.t, blob, { status: 'clean' }, { readThrough: false });
    await refused('scan-pending');
    await setVerdict(f, w.t, blob, { status: 'clean' });
    await share(w, w.plan, w.bob);
  });

  it('stops at the limit, but still changes and removes', async () => {
    const w = await world();
    await Promise.all(
      Array.from({ length: MAX_SHARES }, () =>
        f.authz.setPermission(w.t, {
          object: { type: 'drive_node', id: w.projet },
          subject: person(newId()),
          permission: 'viewer',
        }),
      ),
    );
    await expect(share(w, w.projet, w.bob)).rejects.toBeInstanceOf(ShareLimitError);
    const [first] = await f.drive.listShares(w.t, w.alice, w.projet);
    if (first === undefined) throw new Error('aucun partage');
    await f.drive.share(w.t, w.alice, w.projet, { subject: first.subject, permission: 'editor' });
    await f.drive.unshare(w.t, w.alice, w.projet, first.subject);
    await share(w, w.projet, w.bob);
  });

  it('holds the limit against simultaneous shares', async () => {
    const w = await world();
    const people = Array.from({ length: MAX_SHARES + 10 }, () => ({ userId: newId() }));
    const results = await Promise.allSettled(people.map((p) => share(w, w.projet, p)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(MAX_SHARES);
    expect(await f.drive.listShares(w.t, w.alice, w.projet)).toHaveLength(MAX_SHARES);
  });

  it('tells the owner who has access, and from which folder', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await share(w, w.plan, w.carol);
    expect(await f.drive.listShares(w.t, w.alice, w.plan)).toEqual([
      { subject: person(w.carol.userId), permission: 'viewer', from: null },
      {
        subject: person(w.bob.userId),
        permission: 'editor',
        from: { nodeId: w.projet, name: 'projet' },
      },
    ]);
    expect(await f.drive.listShares(w.t, w.alice, w.secret)).toEqual([]);
    const { items } = await f.drive.listChildren(w.t, w.alice, w.projet, { limit: 10 });
    expect(items.map((n) => [n.name, n.access, n.shared])).toEqual([
      ['sous', 'owner', false],
      ['plan.txt', 'owner', true],
    ]);
    expect(await f.drive.getNode(w.t, w.alice, w.projet)).toMatchObject({ shared: true });
  });
});

describe('a reader', () => {
  it('reads the folder, what it holds and what comes later, and nothing above or beside', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const later = await uploadClean(f, w.t, w.alice, w.sous, 'plus-tard.txt', bytes);
    for (const id of [w.plan, w.note, later.nodeId]) {
      expect(await download(w.t, w.bob, id)).toBe('bonjour');
    }
    for (const id of [w.secret, w.autre, w.root]) {
      await hidden(f.drive.getNode(w.t, w.bob, id));
      await hidden(f.drive.issueDownload(w.t, w.bob, id));
      await hidden(f.drive.listChildren(w.t, w.bob, id, { limit: 10 }));
      await hidden(f.drive.issueArchive(w.t, w.bob, [id]));
    }
    // Le chemin commence au dossier partagé : rien ne nomme ni ne désigne ce qui est au-dessus.
    const top = await f.drive.getNode(w.t, w.bob, w.projet);
    expect(top).toMatchObject({ parentId: null, path: [], access: 'viewer', shared: false });
    expect(await f.drive.getNode(w.t, w.bob, w.note)).toMatchObject({
      parentId: w.sous,
      path: [
        { nodeId: w.projet, name: 'projet' },
        { nodeId: w.sous, name: 'sous' },
      ],
      access: 'viewer',
      ownerId: w.alice.userId,
    });
    const listing = await f.drive.listChildren(w.t, w.bob, w.projet, { limit: 10 });
    expect(listing.items.map((n) => n.access)).toEqual(['viewer', 'viewer']);
    const seen = JSON.stringify([top, listing, await f.drive.listShared(w.t, w.bob, { limit: 9 })]);
    for (const secret of [w.secret, w.root, 'secret', 'autre']) expect(seen).not.toContain(secret);
    await hidden(f.drive.getNode(w.t, w.carol, w.plan));
  });

  it('changes nothing', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const { t, bob } = w;
    await hidden(f.drive.createFolder(t, bob, w.projet, 'x'));
    await hidden(f.drive.ensureFolders(t, bob, w.projet, ['x/y']));
    await hidden(f.drive.updateNode(t, bob, w.plan, { name: 'x' }));
    await hidden(f.drive.trash(t, bob, w.plan));
    await hidden(f.drive.startUpload(t, bob, { parentId: w.projet, name: 'x', sizeBytes: 1 }));
    await hidden(f.drive.startCompression(t, bob, { nodeIds: [w.plan] }));
  });

  it('sees no older version: they may hold what was removed before sharing', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    await share(w, w.plan, w.carol, 'editor');
    const version = newId();
    await f.mdb.env.superuser.query(
      `insert into drive.versions
         (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       select tenant_id, $2, node_id, blob_id, size_bytes, owner_id, created_at
         from drive.nodes where node_id = $1`,
      [w.plan, version],
    );
    await hidden(f.drive.listVersions(w.t, w.bob, w.plan));
    await hidden(f.drive.issueDownload(w.t, w.bob, w.plan, version));
    await hidden(f.drive.restoreVersion(w.t, w.bob, w.plan, version));
    expect(await f.drive.listVersions(w.t, w.carol, w.plan)).toHaveLength(2);
    expect(await download(w.t, w.carol, w.plan, version)).toBe('bonjour');
  });

  it('downloads a single shared file inside an archive, without the name of its folder', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    await share(w, w.autre, w.bob);
    const { url } = await f.drive.issueArchive(w.t, w.bob, [w.plan]);
    const answer = await f.drive.openArchive(url?.split('/').at(-1) ?? '');
    expect(answer?.headers['content-disposition']).not.toContain('projet');
    expect((await readAll(answer?.body ?? null)).includes('plan.txt')).toBe(true);
    await hidden(f.drive.issueArchive(w.t, w.bob, [w.plan, w.note]));
    expect((await f.drive.issueArchive(w.t, w.bob, [w.plan, w.autre])).url).not.toBeNull();
  });
});

describe('an editor', () => {
  it('restores what it trashed itself, never what the owner did', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await f.drive.trash(w.t, w.alice, w.plan);
    await hidden(f.drive.restore(w.t, w.bob, w.plan));
    await f.drive.trash(w.t, w.bob, w.note);
    expect(await f.drive.restore(w.t, w.bob, w.note)).toMatchObject({ parentId: w.sous });
  });

  it('adds, renames, moves and trashes inside the shared folder', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    const { t, bob, alice } = w;
    const mine = await f.drive.createFolder(t, bob, w.projet, 'de bob');
    expect(mine).toMatchObject({ access: 'editor', ownerId: alice.userId });
    const file = await uploadClean(f, t, bob, mine.nodeId, 'b.txt', bytes);
    // Le fichier est au propriétaire du dossier ; la personne qui l'a déposé reste son auteur.
    expect(await f.drive.getNode(t, alice, file.nodeId)).toMatchObject({ access: 'owner' });
    expect(await f.drive.listVersions(t, alice, file.nodeId)).toMatchObject([
      { authorId: bob.userId },
    ]);
    await f.drive.updateNode(t, bob, file.nodeId, { name: 'c.txt' });
    expect(await f.drive.updateNode(t, bob, file.nodeId, { parentId: w.sous })).toMatchObject({
      parentId: w.sous,
    });
    await f.drive.trash(t, bob, file.nodeId);
    const { items } = await f.drive.listTrash(t, alice, { limit: 10 });
    expect(items).toMatchObject([{ nodeId: file.nodeId, trashedBy: bob.userId }]);
    expect((await f.drive.listTrash(t, bob, { limit: 10 })).items).toEqual([]);
    expect(await f.drive.restore(t, alice, file.nodeId)).toMatchObject({
      parentId: w.sous,
      trashedBy: null,
    });
    await f.drive.trash(t, alice, file.nodeId);
    const own = await f.drive.listTrash(t, alice, { limit: 10 });
    expect(own.items).toMatchObject([{ nodeId: file.nodeId, trashedBy: null }]);
  });

  it('never renames, moves nor trashes what was shared itself: its place belongs to the owner', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await share(w, w.autre, w.bob, 'editor');
    for (const id of [w.projet, w.autre]) {
      // « autre.txt » existe à côté de « projet » : le refus ne doit pas le dire.
      await hidden(f.drive.updateNode(w.t, w.bob, id, { name: 'autre.txt' }));
      await hidden(f.drive.updateNode(w.t, w.bob, id, { parentId: w.sous }));
      await hidden(f.drive.trash(w.t, w.bob, id));
    }
    await f.drive.trash(w.t, w.alice, w.autre);
    await hidden(f.drive.restore(w.t, w.bob, w.autre));
  });

  it('takes nothing out of the shared folder, and brings nothing in: a copy only', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    const { t, bob, alice } = w;
    const bobRoot = await f.drive.getRoot(t, bob);
    const own = await uploadClean(f, t, bob, bobRoot.nodeId, 'à moi.txt', bytes);
    const out = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(MoveOutOfShareError);
    await out(f.drive.updateNode(t, bob, w.plan, { parentId: bobRoot.nodeId }));
    await out(f.drive.updateNode(t, bob, own.nodeId, { parentId: w.projet }));
    await hidden(f.drive.updateNode(t, bob, w.plan, { parentId: w.secret }));
    // Deux partages du même propriétaire ne communiquent pas : les autres personnes n'y sont pas les mêmes.
    const apart = await f.drive.createFolder(t, alice, w.root, 'à part');
    await share(w, apart.nodeId, bob, 'editor');
    await out(f.drive.updateNode(t, bob, w.plan, { parentId: apart.nodeId }));
    // Sauf si un dossier partagé les contient tous les deux.
    await share(w, w.sous, bob, 'viewer');
    await f.drive.updateNode(t, bob, w.plan, { parentId: w.sous });
    await f.drive.updateNode(t, bob, w.plan, { parentId: w.projet });
    // Le propriétaire, lui, range où il veut.
    await f.drive.updateNode(t, alice, w.plan, { parentId: apart.nodeId });
  });

  it('restores nothing at the root of the owner', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await f.drive.trash(w.t, w.bob, w.note);
    await f.drive.trash(w.t, w.alice, w.sous);
    await hidden(f.drive.restore(w.t, w.bob, w.note));
    await f.drive.restore(w.t, w.alice, w.sous);
    expect(await f.drive.restore(w.t, w.bob, w.note)).toMatchObject({ parentId: w.sous });
  });

  it('has the strongest of what it was given on the way', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await share(w, w.sous, w.bob, 'editor');
    const { items } = await f.drive.listChildren(w.t, w.bob, w.projet, { limit: 10 });
    expect(items.map((n) => [n.name, n.access])).toEqual([
      ['sous', 'editor'],
      ['plan.txt', 'viewer'],
    ]);
    await f.drive.createFolder(w.t, w.bob, w.sous, 'x');
    await hidden(f.drive.createFolder(w.t, w.bob, w.projet, 'x'));
    expect(await f.drive.getNode(w.t, w.bob, w.note)).toMatchObject({
      access: 'editor',
      path: [{ name: 'projet' }, { name: 'sous' }],
    });
    // Partagé en lecture, dans un dossier partagé en modification : la modification reste.
    await share(w, w.note, w.bob);
    expect(await f.drive.getNode(w.t, w.bob, w.note)).toMatchObject({ access: 'editor' });
  });
});

describe('the antivirus', () => {
  it('opens in the editor what the editor has just written, for the others too (D-90)', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await share(w, w.projet, w.carol);
    const { t, alice, bob, carol } = w;
    const zip = Buffer.from('PK\u0003\u0004');
    const doc = (await uploadClean(f, t, alice, w.projet, 'a.docx', zip)).nodeId;
    const office = f.makeOffice();
    const { accessToken } = await office.open(t, bob, doc);
    const session = await office.resolve(accessToken, doc);
    if (session === null) throw new Error('session refusée');
    await office.lock(session, 'L');
    const text = Buffer.concat([zip, Buffer.from('bob')]);
    expect(await office.save(session, 'L', new Blob([text]).stream(), text.length)).toMatchObject({
      ok: true,
    });
    for (const who of [alice, carol]) {
      await office.open(t, who, doc);
      await expect(f.drive.issueDownload(t, who, doc)).rejects.toBeInstanceOf(ScanBlockedError);
    }
  });

  it('gives others only what is clean and read again, following who dropped it', async () => {
    const w = await world();
    await share(w, w.projet, w.bob, 'editor');
    await share(w, w.projet, w.carol);
    const { t, alice, bob, carol } = w;
    const dropped = (await uploadFile(f.drive, t, bob, w.projet, 'neuf.bin', bytes)).nodeId;
    const blob = await blobIdOf(f, t, dropped);
    const blocked = async (who: DriveActor) => {
      await expect(f.drive.issueDownload(t, who, dropped)).rejects.toBeInstanceOf(ScanBlockedError);
      expect((await f.drive.issueArchive(t, who, [dropped])).url).toBeNull();
    };
    // En attente : qui l'a déposé seulement, pas même le propriétaire du dossier.
    expect(await download(t, bob, dropped)).toBe('bonjour');
    await blocked(alice);
    await blocked(carol);
    // Libéré : toujours à qui l'a déposé seulement.
    await setVerdict(f, t, blob, { status: 'unscannable', reason: 'encrypted' });
    await hidden(f.drive.release(t, alice, dropped));
    await f.drive.release(t, bob, dropped);
    expect(await download(t, bob, dropped)).toBe('bonjour');
    await blocked(alice);
    await blocked(carol);
    // Sain mais pas encore relu : montré « en attente » aux autres.
    await setVerdict(f, t, blob, { status: 'clean' }, { readThrough: false });
    expect(await download(t, bob, dropped)).toBe('bonjour');
    await blocked(carol);
    expect((await f.drive.getNode(t, carol, dropped)).scan?.status).toBe('pending');
    expect((await f.drive.getNode(t, bob, dropped)).scan?.status).toBe('clean');
    await setVerdict(f, t, blob, { status: 'clean' });
    for (const who of [alice, bob, carol]) expect(await download(t, who, dropped)).toBe('bonjour');
  });

  it('stops a link already given when a threat is found', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    const { url } = await f.drive.issueDownload(w.t, w.bob, w.plan);
    await setVerdict(f, w.t, await blobIdOf(f, w.t, w.plan), {
      status: 'infected',
      signature: 'X',
    });
    expect(await f.drive.openDownload(url.split('/').at(-1) ?? '', {})).toBeNull();
  });
});

describe('a link already given', () => {
  const opened = async (url: string) => {
    const answer = await f.drive.openDownload(url.split('/').at(-1) ?? '', {});
    return answer === null ? null : (await readAll(answer.body)).toString();
  };
  /** Le contenu courant de « plan.txt » devient une version, et `text` le remplace. */
  async function rewrite(w: World, text: string) {
    const other = await uploadClean(f, w.t, w.alice, w.secret, `${newId()}.txt`, Buffer.from(text));
    const version = newId();
    await f.mdb.env.superuser.query(
      `insert into drive.versions
         (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       select tenant_id, $2, node_id, blob_id, size_bytes, owner_id, created_at
         from drive.nodes where node_id = $1`,
      [w.plan, version],
    );
    await f.mdb.env.superuser.query(
      'update drive.nodes set blob_id = $2, size_bytes = $3 where node_id = $1',
      [w.plan, await blobIdOf(f, w.t, other.nodeId), text.length],
    );
    return version;
  }

  it('no longer gives a reader what has been replaced since', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    const forBob = await f.drive.issueDownload(w.t, w.bob, w.plan);
    const forAlice = await f.drive.issueDownload(w.t, w.alice, w.plan);
    await rewrite(w, 'caviardé');
    expect(await opened(forBob.url)).toBeNull();
    expect(await opened(forAlice.url)).toBe('bonjour');
    expect(await download(w.t, w.bob, w.plan)).toBe('caviardé');
  });

  it('gives an older version only while the person may still write', async () => {
    const w = await world();
    await share(w, w.plan, w.carol, 'editor');
    const version = await rewrite(w, 'neuf');
    const { url } = await f.drive.issueDownload(w.t, w.carol, w.plan, version);
    expect(await opened(url)).toBe('bonjour');
    await share(w, w.plan, w.carol, 'viewer');
    expect(await opened(url)).toBeNull();
  });
});

describe('a compression', () => {
  const settled = async (t: TenantId, who: DriveActor, jobId: string) => {
    for (;;) {
      const job = f.drive.listArchiveJobs(t, who).find((j) => j.jobId === jobId);
      if (job === undefined) throw new Error('travail disparu');
      if (job.state !== 'queued' && job.state !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  it('of a file shared alone goes to one’s own root, without naming its folder', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const started = await f.drive.startCompression(w.t, w.bob, { nodeIds: [w.plan] });
    expect(started.parentId).toBe(root.nodeId);
    expect(JSON.stringify(started)).not.toContain(w.projet);
    expect(await settled(w.t, w.bob, started.jobId)).toMatchObject({ state: 'done' });
  });

  it('keeps nothing when the access is taken back before its end', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const put = f.storage.put.bind(f.storage);
    // Le retrait tombe quand l'archive est écrite, avant d'être rangée.
    f.storage.put = async (...args: Parameters<typeof put>) => {
      const stored = await put(...args);
      await f.drive.unshare(w.t, w.alice, w.plan, person(w.bob.userId));
      return stored;
    };
    let job;
    try {
      const started = await f.drive.startCompression(w.t, w.bob, { nodeIds: [w.plan] });
      job = await settled(w.t, w.bob, started.jobId);
    } finally {
      f.storage.put = put;
    }
    expect(job).toMatchObject({ state: 'failed', error: 'not-found', resultId: null });
    const { items } = await f.drive.listChildren(w.t, w.bob, root.nodeId, { limit: 10 });
    expect(items).toEqual([]);
  });
});

describe('copying to one’s own files', () => {
  async function copied(t: TenantId, actor: DriveActor, nodeId: string) {
    const started = await f.drive.startCopy(t, actor, nodeId);
    for (;;) {
      const job = f.drive.listArchiveJobs(t, actor).find((j) => j.jobId === started.jobId);
      if (job === undefined) throw new Error('travail introuvable');
      if (job.state !== 'queued' && job.state !== 'running') return job;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  const names = async (t: TenantId, actor: DriveActor, nodeId: string) =>
    (await f.drive.listChildren(t, actor, nodeId, { limit: 50 })).items.map((n) => n.name);

  it('copies a shared folder whole: the copy is the reader’s, and outlives the sharing', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const before = (await f.drive.getUsage(w.t)).usedBytes;
    const job = await copied(w.t, w.bob, w.projet);
    expect(job).toMatchObject({
      kind: 'copy',
      state: 'done',
      sourceId: w.projet,
      sourceName: 'projet',
      name: 'projet',
      parentId: root.nodeId,
      doneBytes: 14,
      totalBytes: 14,
      skippedCount: 0,
      originalsTrashed: null,
    });
    await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
    const copy = await f.drive.getNode(w.t, w.bob, job.resultId ?? '');
    expect(copy).toMatchObject({
      access: 'owner',
      ownerId: w.bob.userId,
      parentId: root.nodeId,
    });
    const { items } = await f.drive.listChildren(w.t, w.bob, copy.nodeId, { limit: 50 });
    expect(items.map((n) => n.name)).toEqual(['sous', 'plan.txt']);
    expect(await names(w.t, w.bob, items[0]?.nodeId ?? '')).toEqual(['note.txt']);
    // Un contenu à part, analysé pour lui-même, et compté dans l'espace.
    const plan = items[1];
    expect(plan?.scan).toMatchObject({ status: 'pending', mine: true });
    expect(await blobIdOf(f, w.t, plan?.nodeId ?? '')).not.toBe(await blobIdOf(f, w.t, w.plan));
    expect(await download(w.t, w.bob, plan?.nodeId ?? '')).toBe('bonjour');
    expect(await f.drive.getUsage(w.t)).toMatchObject({
      usedBytes: before + 14,
      reservedBytes: 0,
    });
  });

  it('copies a file shared alone, never over another, and names nothing around it', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const jobs = [await copied(w.t, w.bob, w.plan), await copied(w.t, w.bob, w.plan)];
    expect(jobs.map((j) => j.name)).toEqual(['plan.txt', 'plan (2).txt']);
    expect(JSON.stringify(jobs)).not.toContain(w.projet);
    expect(await names(w.t, w.bob, root.nodeId)).toEqual(['plan (2).txt', 'plan.txt']);
  });

  it('leaves out what the antivirus did not accept, and copies nothing when nothing is left', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    await setVerdict(f, w.t, await blobIdOf(f, w.t, w.plan), {
      status: 'infected',
      signature: 'Eicar',
    });
    const job = await copied(w.t, w.bob, w.projet);
    expect(job).toMatchObject({
      state: 'done',
      skippedCount: 1,
      skipped: [{ path: 'projet/plan.txt', reason: 'file-infected' }],
    });
    expect(await names(w.t, w.bob, job.resultId ?? '')).toEqual(['sous']);
    expect((await f.drive.getUsage(w.t)).reservedBytes).toBe(0);
    await setVerdict(f, w.t, await blobIdOf(f, w.t, w.note), {
      status: 'infected',
      signature: 'Eicar',
    });
    expect(await copied(w.t, w.bob, w.projet)).toMatchObject({
      state: 'failed',
      error: 'nothing-left',
    });
    expect(await names(w.t, w.bob, root.nodeId)).toEqual(['projet']);
    expect((await f.drive.getUsage(w.t)).reservedBytes).toBe(0);
  });

  it('refuses a lone file at once when the antivirus did not accept it', async () => {
    const w = await world();
    await share(w, w.plan, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    await setVerdict(f, w.t, await blobIdOf(f, w.t, w.plan), {
      status: 'infected',
      signature: 'Eicar',
    });
    await expect(f.drive.startCopy(w.t, w.bob, w.plan)).rejects.toThrow(ScanBlockedError);
  });

  it('is 404 without access, for a root, and in another tenant', async () => {
    const w = await world();
    const other = await f.tenant();
    await share(w, w.projet, w.bob);
    for (const [t, who, id] of [
      [w.t, w.carol, w.projet],
      [w.t, w.bob, w.secret],
      [w.t, w.bob, w.autre],
      [w.t, w.alice, w.root],
      [other.t, other.actor, w.projet],
      [w.t, w.bob, 'pas-un-uuid'],
    ] as const) {
      await expect(f.drive.startCopy(t, who, id)).rejects.toThrow(NotFoundError);
    }
  });

  it('keeps nothing when the access is taken back before its end', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const put = f.storage.put.bind(f.storage);
    const keys: string[] = [];
    f.storage.put = async (...args: Parameters<typeof put>) => {
      const stored = await put(...args);
      keys.push(args[0]);
      if (keys.length === 2) {
        await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
      }
      return stored;
    };
    let job;
    try {
      job = await copied(w.t, w.bob, w.projet);
    } finally {
      f.storage.put = put;
    }
    expect(job).toMatchObject({ state: 'failed', error: 'not-found', resultId: null });
    expect(await names(w.t, w.bob, root.nodeId)).toEqual([]);
    expect((await f.drive.getUsage(w.t)).reservedBytes).toBe(0);
    expect(keys).toHaveLength(2);
    for (const key of keys) await expect(f.storage.get(key)).rejects.toThrow();
  });

  it('says the access is gone, not that nothing could be copied', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    const get = f.storage.get.bind(f.storage);
    f.storage.get = async (...args: Parameters<typeof get>) => {
      await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
      throw new BlobNotFoundError(args[0]);
    };
    try {
      expect(await copied(w.t, w.bob, w.projet)).toMatchObject({
        state: 'failed',
        error: 'not-found',
      });
    } finally {
      f.storage.get = get;
    }
  });

  it('asks room only for what it can copy', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    await setVerdict(f, w.t, await blobIdOf(f, w.t, w.plan), { status: 'pending' });
    // Un très gros fichier en attente ne remplit pas l'espace de qui copie le reste.
    await f.mdb.env.superuser.query('update drive.nodes set size_bytes = $2 where node_id = $1', [
      w.plan,
      15 * 2 ** 30,
    ]);
    expect(await copied(w.t, w.bob, w.projet)).toMatchObject({
      state: 'done',
      totalBytes: 7,
      skipped: [{ path: 'projet/plan.txt', reason: 'scan-pending' }],
    });
  });

  it('leaves out a file over the maximum size, and names it', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    await f.mdb.env.superuser.query('update drive.nodes set size_bytes = $2 where node_id = $1', [
      w.plan,
      15 * 2 ** 30,
    ]);
    expect(await copied(w.t, w.bob, w.projet)).toMatchObject({
      state: 'done',
      skipped: [{ path: 'projet/plan.txt', reason: 'too-large' }],
    });
  });

  it('waits for a sharing change in progress before it lets anything appear', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    const client = await f.mdb.env.superuser.connect();
    try {
      await client.query('begin');
      await client.query(
        "select pg_advisory_xact_lock(hashtext('drive.tree'), hashtext($1::text))",
        [w.root],
      );
      const { jobId } = await f.drive.startCopy(w.t, w.bob, w.projet);
      const state = () => f.drive.listArchiveJobs(w.t, w.bob).find((j) => j.jobId === jobId)?.state;
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(state()).toBe('running');
      await client.query('commit');
      await expect.poll(state, { timeout: 5000 }).toBe('done');
    } finally {
      // Une transaction laissée ouverte resterait à qui reprend la connexion.
      await client.query('rollback');
      client.release();
    }
  });

  it('counts in the daily volume, the items and the space of the tenant', async () => {
    for (const [entitlements, error] of [
      [{ storageGb: 0 }, 'quota-exceeded'],
      [{ uploadGbPerDay: 0 }, 'daily-upload-limit'],
      [{ maxNodes: 1 }, 'too-many-items'],
    ] as const) {
      const w = await world();
      await share(w, w.projet, w.bob);
      const root = await f.drive.getRoot(w.t, w.bob);
      f.setEntitlements(w.t, entitlements);
      expect(await copied(w.t, w.bob, w.projet)).toMatchObject({ state: 'failed', error });
      expect(await names(w.t, w.bob, root.nodeId)).toEqual([]);
    }
  });

  it('runs two copies asked together, without mixing them', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    const root = await f.drive.getRoot(w.t, w.bob);
    const jobs = await Promise.all([
      copied(w.t, w.bob, w.projet),
      copied(w.t, w.bob, w.projet),
      copied(w.t, w.alice, w.projet),
    ]);
    expect(jobs.map((j) => j.state)).toEqual(['done', 'done', 'done']);
    expect(await names(w.t, w.bob, root.nodeId)).toEqual(['projet', 'projet (2)']);
  });

  it('stops when a content changes size meanwhile, and says so', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    const longer = await uploadClean(
      f,
      w.t,
      w.alice,
      w.secret,
      'long.txt',
      Buffer.from('bonsoir !'),
    );
    const put = f.storage.put.bind(f.storage);
    let first = true;
    f.storage.put = async (...args: Parameters<typeof put>) => {
      const stored = await put(...args);
      if (first) {
        first = false;
        await f.mdb.env.superuser.query(
          `update drive.nodes n set blob_id = o.blob_id, size_bytes = o.size_bytes
             from drive.nodes o where o.node_id = $1 and n.node_id = any($2::uuid[])`,
          [longer.nodeId, [w.plan, w.note]],
        );
      }
      return stored;
    };
    try {
      expect(await copied(w.t, w.bob, w.projet)).toMatchObject({
        state: 'failed',
        error: 'changed',
      });
    } finally {
      f.storage.put = put;
    }
  });
});

describe('taking an access back', () => {
  /** Un document ouvert et verrouillé par `who`. */
  async function editing(w: World, who: DriveActor, nodeId?: string) {
    const doc =
      nodeId ??
      (await uploadClean(f, w.t, w.alice, w.projet, 'v.docx', Buffer.from('PK\u0003\u0004')))
        .nodeId;
    const office = f.makeOffice();
    if (nodeId === undefined) await share(w, w.projet, w.bob, 'editor');
    const { accessToken } = await office.open(w.t, who, doc);
    const session = await office.resolve(accessToken, doc);
    if (session === null) throw new Error('session refusée');
    expect(await office.lock(session, 'L')).toEqual({ ok: true });
    return { doc, session, office };
  }

  it('leaves no lock behind: the owner may trash the file at once', async () => {
    for (const end of [
      (w: World) => f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId)),
      (w: World) => share(w, w.projet, w.bob, 'viewer'),
    ]) {
      const w = await world();
      const { doc, session, office } = await editing(w, w.bob);
      await expect(f.drive.trash(w.t, w.alice, doc)).rejects.toBeInstanceOf(FileInUseError);
      await end(w);
      await f.drive.trash(w.t, w.alice, doc);
      await hidden(office.lock(session, 'L'));
    }
  });

  it('keeps the lock while someone else may still write', async () => {
    const w = await world();
    const { doc } = await editing(w, w.bob);
    await editing(w, w.alice, doc);
    await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
    await expect(f.drive.trash(w.t, w.alice, doc)).rejects.toBeInstanceOf(FileInUseError);
  });

  it('closes everything at once: pages, links, archives and the editor', async () => {
    const w = await world();
    const { t, alice, bob } = w;
    const doc = await uploadClean(f, t, alice, w.projet, 'a.docx', Buffer.from('PK\u0003\u0004'));
    await share(w, w.projet, bob, 'editor');
    const office = f.makeOffice();
    const { url } = await f.drive.issueDownload(t, bob, w.plan);
    const archive = await f.drive.issueArchive(t, bob, [w.projet]);
    expect(archive.url).not.toBeNull();
    const { accessToken } = await office.open(t, bob, doc.nodeId);
    expect(await office.resolve(accessToken, doc.nodeId)).toMatchObject({ canWrite: true });
    const { uploadId } = await f.drive.startUpload(t, bob, {
      parentId: w.projet,
      name: 'tard.txt',
      sizeBytes: bytes.length,
    });
    await f.drive.unshare(t, alice, w.projet, person(bob.userId));
    await hidden(f.drive.getNode(t, bob, w.plan));
    expect(await f.drive.openDownload(url.split('/').at(-1) ?? '', {})).toBeNull();
    expect(await f.drive.openArchive(archive.url?.split('/').at(-1) ?? '')).toBeNull();
    expect(await office.resolve(accessToken, doc.nodeId)).toBeNull();
    await hidden(f.drive.receiveUpload(t, bob, uploadId, new Blob([bytes]).stream()));
    expect((await f.drive.listShared(t, bob, { limit: 10 })).items).toEqual([]);
    // Répétable.
    await f.drive.unshare(t, alice, w.projet, person(bob.userId));
  });

  it('from editor to reader, ends the writing', async () => {
    const w = await world();
    const { t, alice, bob } = w;
    const doc = await uploadClean(f, t, alice, w.projet, 'a.docx', Buffer.from('PK\u0003\u0004'));
    await share(w, w.projet, bob, 'editor');
    const office = f.makeOffice();
    const { accessToken } = await office.open(t, bob, doc.nodeId);
    await share(w, w.projet, bob, 'viewer');
    expect(await office.resolve(accessToken, doc.nodeId)).toBeNull();
    const again = await office.open(t, bob, doc.nodeId);
    expect(await office.resolve(again.accessToken, doc.nodeId)).toMatchObject({ canWrite: false });
    await hidden(f.drive.createFolder(t, bob, w.projet, 'x'));
  });
});

describe('shared with me', () => {
  it('lists what was given, by name, once, and only while it is alive', async () => {
    const w = await world();
    const { t, alice, bob } = w;
    await share(w, w.projet, bob);
    await share(w, w.note, bob, 'editor');
    await share(w, w.autre, bob, 'editor');
    const names = async () =>
      (await f.drive.listShared(t, bob, { limit: 10 })).items.map((n) => [n.name, n.access]);
    // « note.txt » est déjà dans « projet ».
    expect(await names()).toEqual([
      ['projet', 'viewer'],
      ['autre.txt', 'editor'],
    ]);
    const first = await f.drive.listShared(t, bob, { limit: 1 });
    expect(first.items).toMatchObject([
      { name: 'projet', parentId: null, path: [], ownerId: alice.userId },
    ]);
    const second = await f.drive.listShared(t, bob, { limit: 1, cursor: first.next ?? '' });
    expect(second.items.map((n) => n.name)).toEqual(['autre.txt']);
    expect(second.next).toBeNull();
    // Un parent à la corbeille masque aussi le partage ; le restaurer le rend.
    await f.drive.trash(t, alice, w.secret);
    expect(await names()).toEqual([]);
    await hidden(f.drive.getNode(t, bob, w.projet));
    await f.drive.restore(t, alice, w.secret);
    expect(await names()).toHaveLength(2);
    // Rien de tout cela chez son propriétaire, ni chez une autre personne.
    expect((await f.drive.listShared(t, alice, { limit: 10 })).items).toEqual([]);
    expect((await f.drive.listShared(t, w.carol, { limit: 10 })).items).toEqual([]);
  });

  it('reaches the members of a group', async () => {
    const w = await world();
    const group = newId();
    f.groups.add(group);
    await f.authz.writeRelations(w.t, [
      { object: { type: 'group', id: group }, relation: 'member', subject: person(w.bob.userId) },
    ]);
    const subject = { type: 'group', id: group } as const;
    await f.drive.share(w.t, w.alice, w.projet, { subject, permission: 'editor' });
    expect(await f.drive.listShares(w.t, w.alice, w.projet)).toEqual([
      { subject, permission: 'editor', from: null },
    ]);
    expect(await f.drive.getNode(w.t, w.bob, w.plan)).toMatchObject({ access: 'editor' });
    expect((await f.drive.listShared(w.t, w.bob, { limit: 10 })).items).toHaveLength(1);
    await hidden(f.drive.getNode(w.t, w.carol, w.plan));
    await f.drive.unshare(w.t, w.alice, w.projet, subject);
    await hidden(f.drive.getNode(w.t, w.bob, w.plan));
  });

  describe('search (D-130)', () => {
    type Query = Omit<Parameters<typeof f.drive.search>[2], 'limit'>;
    const search = async (w: World, who: DriveActor, q: Query) =>
      (await f.drive.search(w.t, who, { limit: 50, ...q })).items;
    const names = async (w: World, who: DriveActor, q: Query) =>
      (await search(w, who, q)).map((n) => n.name);

    it('finds what a shared folder holds, at any depth, and nothing beside it', async () => {
      const w = await world();
      expect(await names(w, w.bob, { q: 't' })).toEqual([]);
      await share(w, w.projet, w.bob, 'editor');
      expect(await names(w, w.bob, { q: 't' })).toEqual(['projet', 'note.txt', 'plan.txt']);
      expect(await names(w, w.bob, { q: 'autre' })).toEqual([]);
      expect(await names(w, w.bob, { q: 'secret' })).toEqual([]);
      expect(await names(w, w.carol, { q: 't' })).toEqual([]);
      // Les siens d'abord cherchés, puis ceux des autres : une seule liste.
      const mine = (await f.drive.getRoot(w.t, w.bob)).nodeId;
      await f.drive.createFolder(w.t, w.bob, mine, 'notes à moi');
      expect(await names(w, w.bob, { q: 'note' })).toEqual(['notes à moi', 'note.txt']);
    });

    it('never names what is above the share, and says what may be done', async () => {
      const w = await world();
      await share(w, w.projet, w.bob, 'editor');
      const [note] = await search(w, w.bob, { q: 'note' });
      expect(note).toMatchObject({ access: 'editor', ownerId: w.alice.userId, parentId: w.sous });
      expect(note?.path.map((p) => p.name)).toEqual(['projet', 'sous']);
      const [projet] = await search(w, w.bob, { q: 'projet' });
      expect(projet).toMatchObject({ access: 'editor', parentId: null, path: [] });
      await share(w, w.plan, w.carol);
      const [plan] = await search(w, w.carol, { q: 'plan' });
      expect(plan).toMatchObject({ access: 'viewer', parentId: null, path: [] });
      expect(JSON.stringify([note, projet, plan])).not.toContain('secret');
      expect(JSON.stringify([note, projet, plan])).not.toContain(w.secret);
      // Comme la fiche de chacun.
      expect(note).toEqual(await f.drive.getNode(w.t, w.bob, w.note));
    });

    it('gives the strongest of the accesses, wherever they come from', async () => {
      const w = await world();
      await share(w, w.projet, w.bob);
      await share(w, w.sous, w.bob, 'editor');
      const [note] = await search(w, w.bob, { q: 'note' });
      expect(note).toMatchObject({ access: 'editor' });
      expect(note?.path.map((p) => p.name)).toEqual(['projet', 'sous']);
      expect((await search(w, w.bob, { q: 'plan' }))[0]).toMatchObject({ access: 'viewer' });
    });

    it('forgets a share taken back, and what the trash hides', async () => {
      const w = await world();
      await share(w, w.projet, w.bob);
      await f.drive.trash(w.t, w.alice, w.sous);
      expect(await names(w, w.bob, { q: 't' })).toEqual(['projet', 'plan.txt']);
      await f.drive.restore(w.t, w.alice, w.sous);
      expect(await names(w, w.bob, { q: 'note' })).toEqual(['note.txt']);
      await f.drive.trash(w.t, w.alice, w.secret);
      expect(await names(w, w.bob, { q: 't' })).toEqual([]);
      await f.drive.restore(w.t, w.alice, w.secret);
      await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
      expect(await names(w, w.bob, { q: 't' })).toEqual([]);
    });

    it('checks each result again: a share taken back while searching shows nothing', async () => {
      const w = await world();
      await share(w, w.projet, w.bob);
      const late = createDriveModule({
        ...f.deps,
        authz: {
          ...f.authz,
          // Le partage est retiré juste après la liste de ce qui est ouvert.
          listObjects: async (...args) => {
            const open = await f.authz.listObjects(...args);
            await f.drive.unshare(w.t, w.alice, w.projet, person(w.bob.userId));
            return open;
          },
        },
      });
      expect(await names(w, w.bob, { q: 'note' })).toEqual(['note.txt']);
      expect(await late.search(w.t, w.bob, { q: 't', limit: 50 })).toMatchObject({ items: [] });
    });

    it('finds what a group is given, until one leaves it', async () => {
      const w = await world();
      const group = newId();
      f.groups.add(group);
      const member = {
        object: { type: 'group', id: group },
        relation: 'member',
        subject: person(w.bob.userId),
      } as const;
      await f.authz.writeRelations(w.t, [member]);
      const subject = { type: 'group', id: group } as const;
      await f.drive.share(w.t, w.alice, w.projet, { subject, permission: 'viewer' });
      // Donné aussi à Bob en personne : trouvé une seule fois.
      await share(w, w.sous, w.bob);
      expect(await names(w, w.bob, { type: 'text' })).toEqual(['note.txt', 'plan.txt']);
      expect(await names(w, w.carol, { type: 'text' })).toEqual([]);
      await f.authz.deleteRelations(w.t, [member]);
      expect(await names(w, w.bob, { type: 'text' })).toEqual(['note.txt']);
    });

    it('keeps to one owner, or to the others, or to oneself', async () => {
      const w = await world();
      await share(w, w.plan, w.bob);
      const mine = (await f.drive.getRoot(w.t, w.bob)).nodeId;
      await f.drive.createFolder(w.t, w.bob, mine, 'plans');
      expect(await names(w, w.bob, { q: 'plan' })).toEqual(['plans', 'plan.txt']);
      expect(await names(w, w.bob, { q: 'plan', owner: 'me' })).toEqual(['plans']);
      expect(await names(w, w.bob, { q: 'plan', owner: 'others' })).toEqual(['plan.txt']);
      expect(await names(w, w.bob, { owner: w.alice.userId })).toEqual(['plan.txt']);
      expect(await names(w, w.bob, { owner: w.bob.userId })).toEqual(['plans']);
      // Demander les fichiers de quelqu'un ne montre que ce qu'il a partagé.
      expect(await names(w, w.bob, { owner: w.carol.userId })).toEqual([]);
      expect(await names(w, w.carol, { owner: w.alice.userId })).toEqual([]);
    });

    it('looks inside a folder one may open, and refuses any other the same way', async () => {
      const w = await world();
      await share(w, w.projet, w.bob);
      expect(await names(w, w.bob, { q: 't', within: w.projet })).toEqual(['note.txt', 'plan.txt']);
      expect(await names(w, w.bob, { within: w.sous })).toEqual(['note.txt']);
      expect(await names(w, w.alice, { within: w.secret, type: 'folder' })).toEqual([
        'projet',
        'sous',
      ]);
      expect(await names(w, w.bob, { within: w.projet, owner: 'me' })).toEqual([]);
      await hidden(search(w, w.bob, { q: 'autre', within: w.secret }));
      await hidden(search(w, w.bob, { q: 'a', within: newId() }));
      await hidden(search(w, w.bob, { q: 'a', within: 'x' }));
      await hidden(search(w, w.bob, { q: 'a', within: w.plan }));
      await f.drive.trash(w.t, w.alice, w.sous);
      await hidden(search(w, w.alice, { q: 'a', within: w.sous }));
    });

    it('stays within one tenant', async () => {
      const w = await world();
      const other = await f.tenant();
      await share(w, w.projet, w.bob);
      expect((await f.drive.search(other.t, w.bob, { q: 'plan', limit: 9 })).items).toEqual([]);
      await hidden(f.drive.search(other.t, w.bob, { q: 'plan', within: w.projet, limit: 9 }));
    });

    it('pages through one’s own files and those of others together', async () => {
      const w = await world();
      await share(w, w.projet, w.bob);
      const mine = (await f.drive.getRoot(w.t, w.bob)).nodeId;
      for (const name of ['a t', 'z t']) await f.drive.createFolder(w.t, w.bob, mine, name);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: Awaited<ReturnType<typeof f.drive.search>> = await f.drive.search(w.t, w.bob, {
          q: 't',
          limit: 2,
          ...(cursor === null ? {} : { cursor }),
        });
        seen.push(...page.items.map((n) => n.name));
        cursor = page.next;
      } while (cursor !== null && seen.length < 20);
      expect(seen).toEqual(['a t', 'projet', 'z t', 'note.txt', 'plan.txt']);
    });
  });

  it('keeps recent files and favourites to one’s own tree', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await f.drive.getRoot(w.t, w.bob);
    expect((await f.drive.listRecent(w.t, w.bob, { limit: 10 })).items).toEqual([]);
    // Un favori que la vue ne montrerait pas compterait dans le plafond sans pouvoir être retrouvé.
    await hidden(f.drive.setFavorite(w.t, w.bob, w.plan, true));
  });

  it('forgets the shares of what is erased', async () => {
    const w = await world();
    await share(w, w.projet, w.bob);
    await share(w, w.note, w.carol);
    await f.drive.trash(w.t, w.alice, w.projet);
    await f.drive.emptyTrash(w.t, w.alice);
    const objects = [w.projet, w.note].map((id) => ({ type: 'drive_node', id }));
    expect(await f.authz.listGrants(w.t, objects)).toEqual([]);
  });
});

describe('a file open in the editor', () => {
  it('cannot be trashed by another person', async () => {
    const w = await world();
    const { t, alice, bob } = w;
    const doc = await uploadClean(f, t, alice, w.projet, 'a.docx', Buffer.from('PK\u0003\u0004'));
    await share(w, w.projet, bob, 'editor');
    const office = f.makeOffice();
    const { accessToken } = await office.open(t, alice, doc.nodeId);
    const session = await office.resolve(accessToken, doc.nodeId);
    if (session === null) throw new Error('session refusée');
    await office.lock(session, 'L');
    await expect(f.drive.trash(t, bob, doc.nodeId)).rejects.toBeInstanceOf(FileInUseError);
  });
});
