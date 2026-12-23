// Téléchargement de plusieurs éléments en une archive ZIP : droits, statut d'analyse, limites, flux.
import { randomBytes } from 'node:crypto';
import { newId, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ARCHIVE_MAX_BYTES,
  ARCHIVE_MAX_ENTRIES,
  ARCHIVE_MAX_TICKET_USES,
  ArchiveTooLargeError,
  BlobNotFoundError,
  type BlobStorage,
  type DriveActor,
  type DriveApi,
  NotFoundError,
} from '../src/index.ts';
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
import { readZip } from './zip.ts';

let f: DriveFixture;
beforeAll(async () => {
  f = await startDriveFixture();
});
afterAll(async () => {
  await f.close();
});

const NOTE = 'Fichiers absents - Missing files.txt';
const ticketOf = (url: string | null) => (url ?? '').replace('/api/v1/drive/archives/', '');

async function open(url: string | null, drive: DriveApi = f.drive) {
  const res = await drive.openArchive(ticketOf(url));
  if (res === null) throw new Error('archive refusée');
  return res;
}
const contentsOf = async (url: string | null, drive?: DriveApi) =>
  new Map(
    readZip(await readAll((await open(url, drive)).body)).map((e) => [e.name, e.data.toString()]),
  );

/** `Projet/{a.txt, Été/ça.txt, Vide/}` et `seul.txt`, tous sains. */
async function project() {
  const { t, actor, root } = await f.tenant();
  const folder = await f.drive.createFolder(t, actor, root, 'Projet');
  const summer = await f.drive.createFolder(t, actor, folder.nodeId, 'Été');
  await f.drive.createFolder(t, actor, folder.nodeId, 'Vide');
  const add = (parentId: string, name: string) =>
    uploadClean(f, t, actor, parentId, name, Buffer.from(`contenu de ${name}`));
  const a = await add(folder.nodeId, 'a.txt');
  const b = await add(summer.nodeId, 'ça.txt');
  const alone = await add(root, 'seul.txt');
  return { t, actor, root, folder, summer, a, b, alone, add };
}

/** Le stockage réel, avec de quoi agir juste avant la lecture d'un contenu. */
const hooked = (get: BlobStorage['get']): DriveApi =>
  f.makeDrive(1024 * MIB, undefined, { ...f.storage, get });

const issue = (t: TenantId, actor: DriveActor, ...nodes: { nodeId: string }[]) =>
  f.drive.issueArchive(
    t,
    actor,
    nodes.map((n) => n.nodeId),
  );

describe('drive archives: contents', () => {
  it('holds the whole folder, empty folders and accented names included', async () => {
    const { t, actor, folder } = await project();
    const link = await issue(t, actor, folder);
    expect(link.url).toMatch(/^\/api\/v1\/drive\/archives\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    const ttl = Date.parse(link.expiresAt ?? '') - Date.now();
    expect(ttl).toBeGreaterThan(4 * 60_000);
    expect(ttl).toBeLessThanOrEqual(5 * 60_000);
    expect([link.skipped, link.skippedCount]).toEqual([[], 0]);
    const res = await open(link.url);
    expect(res.headers).toEqual({
      'content-type': 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
      'cross-origin-resource-policy': 'same-origin',
      'referrer-policy': 'no-referrer',
      'cache-control': 'private, no-store',
      'accept-ranges': 'none',
      'content-disposition': `attachment; filename="Projet.zip"; filename*=UTF-8''Projet.zip`,
    });
    const entries = readZip(await readAll(res.body)).map((e) => [e.name, e.data.toString()]);
    expect(entries).toEqual([
      ['Projet/', ''],
      ['Projet/a.txt', 'contenu de a.txt'],
      ['Projet/Vide/', ''],
      ['Projet/Été/', ''],
      ['Projet/Été/ça.txt', 'contenu de ça.txt'],
    ]);
    const { rows } = await f.mdb.env.superuser.query(
      'select downloads::int from drive.daily_stats where tenant_id = $1',
      [t],
    );
    expect(rows).toEqual([{ downloads: 1 }]);
  });

  it('writes once what is chosen twice, itself and through its folder', async () => {
    const { t, actor, folder, summer, b, alone } = await project();
    const { url } = await issue(t, actor, b, alone, folder, summer, alone);
    expect([...(await contentsOf(url)).keys()]).toEqual([
      'seul.txt',
      'Projet/',
      'Projet/a.txt',
      'Projet/Vide/',
      'Projet/Été/',
      'Projet/Été/ça.txt',
    ]);
  });

  it('is named after the folder the items come from, unless it is the root', async () => {
    const { t, actor, folder, summer, a, alone } = await project();
    const nameOf = async (...nodes: { nodeId: string }[]) => {
      const res = await open((await issue(t, actor, ...nodes)).url);
      await res.body.cancel();
      return /filename="([^"]*)"/.exec(res.headers['content-disposition'] ?? '')?.[1];
    };
    expect(await nameOf(a, summer)).toBe('Projet.zip');
    expect(await nameOf(folder, alone)).toBe('archive.zip');
    expect(await nameOf(a, alone)).toBe('archive.zip');
  });

  it('leaves out what is in the trash', async () => {
    const { t, actor, folder, summer } = await project();
    await f.drive.trash(t, actor, summer.nodeId);
    const { url } = await issue(t, actor, folder);
    expect([...(await contentsOf(url)).keys()]).toEqual([
      'Projet/',
      'Projet/a.txt',
      'Projet/Vide/',
    ]);
  });
});

describe('drive archives: scan status (D-90)', () => {
  it('leaves out a refused file, names it in the answer and in the archive', async () => {
    const { t, actor, folder, a, b } = await project();
    await setVerdict(f, t, await blobIdOf(f, t, a.nodeId), {
      status: 'infected',
      signature: 'Eicar',
    });
    // En attente : permis à son déposant, comme au téléchargement d'un seul fichier.
    await setVerdict(f, t, await blobIdOf(f, t, b.nodeId), { status: 'pending' });
    const link = await issue(t, actor, folder);
    expect(link.skipped).toEqual([{ nodeId: a.nodeId, name: 'a.txt', reason: 'file-infected' }]);
    expect(link.skippedCount).toBe(1);
    const contents = await contentsOf(link.url);
    expect(contents.has('Projet/a.txt')).toBe(false);
    expect(contents.get('Projet/Été/ça.txt')).toBe('contenu de ça.txt');
    expect([...contents.keys()].at(-1)).toBe(NOTE);
    expect(contents.get(NOTE)).toContain('Projet/a.txt : fichier infecté / infected file\r\n');
    // Le nom de la menace n'est pas donné.
    expect(contents.get(NOTE)).not.toContain('Eicar');
  });

  it('leaves out an infected file even once released: it is downloaded alone, after a warning', async () => {
    const { t, actor, folder, a, b } = await project();
    const release = async (nodeId: string) => {
      const blobId = await blobIdOf(f, t, nodeId);
      await setVerdict(f, t, blobId, { status: 'infected', signature: 'Eicar' });
      await f.mdb.env.superuser.query(
        'update drive.blobs set released_at = now(), released_by = $3 where tenant_id = $1 and blob_id = $2',
        [t, blobId, actor.userId],
      );
    };
    await release(a.nodeId);
    await f.drive.issueDownload(t, actor, a.nodeId);
    const link = await issue(t, actor, folder);
    expect(link.skipped.map((s) => s.name)).toEqual(['a.txt']);
    // Même règle au moment d'écrire.
    await release(b.nodeId);
    expect((await contentsOf(link.url)).has('Projet/Été/ça.txt')).toBe(false);
  });

  it('decides at the moment each file is written, not when the archive is asked for', async () => {
    const { t, actor, folder, b } = await project();
    const { url } = await issue(t, actor, folder);
    const late = await blobIdOf(f, t, b.nodeId);
    const drive = hooked(async (key, range) => {
      // a.txt part : le verdict de ça.txt tombe.
      await setVerdict(f, t, late, { status: 'infected', signature: 'Eicar' });
      return f.storage.get(key, range);
    });
    const contents = await contentsOf(url, drive);
    expect(contents.has('Projet/a.txt')).toBe(true);
    expect(contents.has('Projet/Été/ça.txt')).toBe(false);
    expect(contents.get(NOTE)).toContain('Projet/Été/ça.txt : fichier infecté');
  });

  it('offers no archive when every file is refused', async () => {
    const { t, actor, a, b } = await project();
    for (const { nodeId } of [a, b]) {
      await setVerdict(f, t, await blobIdOf(f, t, nodeId), {
        status: 'unscannable',
        reason: 'encrypted',
      });
    }
    const link = await issue(t, actor, a, b);
    expect([link.url, link.expiresAt, link.skippedCount]).toEqual([null, null, 2]);
    expect(link.skipped.map((s) => s.reason)).toEqual(['file-unscannable', 'file-unscannable']);
  });

  it('names at most 100 refused files, and counts them all', async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Lot');
    const one = await uploadFile(f.drive, t, actor, folder.nodeId, 'f.txt', Buffer.from('x'));
    await setVerdict(f, t, await blobIdOf(f, t, one.nodeId), {
      status: 'infected',
      signature: 'Eicar',
    });
    await f.mdb.env.superuser.query(
      `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes)
       select tenant_id, gen_random_uuid(), kind, owner_id, root_id, parent_id, 'g' || i, 'g' || i, blob_id, size_bytes
         from drive.nodes, generate_series(1, 120) i where tenant_id = $1 and node_id = $2`,
      [t, one.nodeId],
    );
    const link = await issue(t, actor, folder);
    expect([link.url, link.skipped.length, link.skippedCount]).toEqual([null, 100, 121]);
  });
});

describe('drive archives: what changes while it is written', () => {
  it('goes on without a file that has just been deleted, moved out of reach or lost', async () => {
    const { t, actor, folder, add, b } = await project();
    const lost = await add(folder.nodeId, 'perdu.txt');
    const lostBlob = await blobIdOf(f, t, lost.nodeId);
    const { url } = await issue(t, actor, folder);
    const drive = hooked(async (key, range) => {
      if (key.includes(lostBlob)) throw new BlobNotFoundError(null);
      await f.drive.trash(t, actor, b.nodeId).catch(() => undefined);
      return f.storage.get(key, range);
    });
    const contents = await contentsOf(url, drive);
    expect([...contents.keys()]).toEqual([
      'Projet/',
      'Projet/a.txt',
      'Projet/Vide/',
      'Projet/Été/',
      NOTE,
    ]);
    expect(contents.get(NOTE)).toContain('Projet/Été/ça.txt : supprimé ou déplacé entre-temps');
    expect(contents.get(NOTE)).toContain('Projet/perdu.txt : contenu introuvable');
  });

  it('fails, rather than end normally, when the storage breaks or the account is disabled', async () => {
    const { t, actor, folder } = await project();
    const broken = hooked(() => Promise.reject(new Error('stockage coupé')));
    const { body } = await open((await issue(t, actor, folder)).url, broken);
    await expect(readAll(body)).rejects.toThrow('stockage coupé');

    const revoked = hooked((key, range) => {
      f.disabled.add(actor.userId);
      return f.storage.get(key, range);
    });
    const second = await open((await issue(t, actor, folder)).url, revoked);
    await expect(readAll(second.body)).rejects.toThrow();
  });

  it('stops checking the files when the client leaves, even if every one of them is refused', async () => {
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Lot');
    const one = await uploadClean(f, t, actor, folder.nodeId, 'f.txt', Buffer.from('x'));
    await f.mdb.env.superuser.query(
      `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key, blob_id, size_bytes)
       select tenant_id, gen_random_uuid(), kind, owner_id, root_id, parent_id, 'g' || i, 'g' || i, blob_id, size_bytes
         from drive.nodes, generate_series(1, 2000) i where tenant_id = $1 and node_id = $2`,
      [t, one.nodeId],
    );
    const { url } = await issue(t, actor, folder);
    await setVerdict(f, t, await blobIdOf(f, t, one.nodeId), {
      status: 'infected',
      signature: 'Eicar',
    });
    const isActive = vi.spyOn(f.identity, 'isActive');
    try {
      const reader = (await open(url)).body.getReader();
      // L'en-tête du dossier ; ensuite, plus rien ne s'écrit.
      await reader.read();
      await reader.read();
      await vi.waitFor(() => {
        expect(isActive.mock.calls.length).toBeGreaterThan(5);
      });
      await reader.cancel();
      const checked = isActive.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(isActive.mock.calls.length).toBe(checked);
      expect(checked).toBeLessThan(2000);
    } finally {
      isActive.mockRestore();
    }
  });

  it('stops reading the storage when the client leaves', async () => {
    const { t, actor, folder, add } = await project();
    await add(folder.nodeId, 'b.txt');
    const cancel = vi.fn();
    const get = vi.fn(() =>
      Promise.resolve({
        size: 16,
        body: new ReadableStream<Uint8Array>({
          pull: (c) => {
            c.enqueue(new Uint8Array(1));
          },
          cancel,
        }),
      }),
    );
    const { body } = await open((await issue(t, actor, folder)).url, hooked(get));
    const reader = body.getReader();
    await vi.waitFor(async () => {
      await reader.read();
      expect(get).toHaveBeenCalled();
    });
    await reader.read();
    await reader.cancel();
    expect(cancel).toHaveBeenCalledOnce();
    expect(get).toHaveBeenCalledOnce();
  });
});

describe('drive archives: limits', () => {
  it('refuses more than 10,000 items', async () => {
    expect(ARCHIVE_MAX_ENTRIES).toBe(10_000);
    const { t, actor, root } = await f.tenant();
    const folder = await f.drive.createFolder(t, actor, root, 'Plein');
    const fill = (from: number, to: number) =>
      f.mdb.env.superuser.query(
        `insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name, name_key)
         select $1, gen_random_uuid(), 'folder', $2, $3, $4, 'd' || i, 'd' || i from generate_series($5::int, $6::int) i`,
        [t, actor.userId, root, folder.nodeId, from, to],
      );
    // Le dossier compte aussi.
    await fill(1, 9_999);
    const { url } = await issue(t, actor, folder);
    expect((await contentsOf(url)).size).toBe(10_000);
    await fill(10_000, 10_000);
    await expect(issue(t, actor, folder)).rejects.toThrow(ArchiveTooLargeError);
  });

  it('refuses more than 20 GiB', async () => {
    expect(ARCHIVE_MAX_BYTES).toBe(20 * 2 ** 30);
    const { t, actor, folder, a } = await project();
    await f.mdb.env.superuser.query(
      'update drive.nodes set size_bytes = $3 where tenant_id = $1 and node_id = $2',
      [t, a.nodeId, ARCHIVE_MAX_BYTES],
    );
    await expect(issue(t, actor, folder)).rejects.toThrow(ArchiveTooLargeError);
  });

  it('stays under 20 GiB when a file grows after the check', async () => {
    const { t, actor, folder, b } = await project();
    const { url } = await issue(t, actor, folder);
    const grown = await blobIdOf(f, t, b.nodeId);
    const drive = hooked(async (key, range) => {
      await f.mdb.env.superuser.query(
        'update drive.blobs set size_bytes = $3 where tenant_id = $1 and blob_id = $2',
        [t, grown, ARCHIVE_MAX_BYTES],
      );
      return f.storage.get(key, range);
    });
    const contents = await contentsOf(url, drive);
    expect(contents.has('Projet/Été/ça.txt')).toBe(false);
    expect(contents.get(NOTE)).toContain('Projet/Été/ça.txt : archive trop grosse');
  });

  it('refuses an empty or malformed choice', async () => {
    const { t, actor } = await project();
    await expect(f.drive.issueArchive(t, actor, [])).rejects.toThrow();
    await expect(issue(t, actor, { nodeId: "x'" })).rejects.toThrow(NotFoundError);
  });
});

describe('drive archives: who may', () => {
  it('answers not found to another member, another tenant, and for the root, the trash or one bad item', async () => {
    const { t, actor, root, folder, a, alone } = await project();
    const other = await f.tenant();
    const carol: DriveActor = { userId: newId() };
    await f.drive.getRoot(t, carol);
    const refused = async (tenant: TenantId, who: DriveActor, ...ids: string[]) => {
      await expect(f.drive.issueArchive(tenant, who, ids)).rejects.toThrow(NotFoundError);
    };
    await refused(t, carol, folder.nodeId);
    await refused(t, carol, a.nodeId);
    await refused(other.t, other.actor, folder.nodeId);
    await refused(other.t, actor, folder.nodeId);
    await refused(t, actor, root);
    await refused(t, actor, a.nodeId, newId());
    const hers = await uploadClean(
      f,
      t,
      carol,
      (await f.drive.getRoot(t, carol)).nodeId,
      'c',
      Buffer.from('c'),
    );
    await refused(t, actor, a.nodeId, hers.nodeId);
    await f.drive.trash(t, actor, folder.nodeId);
    await refused(t, actor, folder.nodeId);
    await refused(t, actor, a.nodeId);
    await refused(t, actor, alone.nodeId, a.nodeId);
  });

  it('serves a ticket three times, for five minutes, as an archive only', async () => {
    const { t, actor, folder, a } = await project();
    const { url } = await issue(t, actor, folder);
    const ticket = ticketOf(url);
    expect(ARCHIVE_MAX_TICKET_USES).toBe(3);
    expect(await f.drive.openDownload(ticket, {})).toBeNull();
    const single = await f.drive.issueDownload(t, actor, a.nodeId);
    expect(await f.drive.openArchive(single.url.split('/').at(-1) ?? '')).toBeNull();
    // Refusé faute de place : la requête n'est pas décomptée.
    await expect(
      f.drive.openArchive(ticket, {
        admit: (key) => {
          throw new Error(key);
        },
      }),
    ).rejects.toThrow(`${t}:${actor.userId}`);
    for (let i = 0; i < 3; i += 1) await (await open(url)).body.cancel();
    expect(await f.drive.openArchive(ticket)).toBeNull();

    // La place se prend avant de parcourir quoi que ce soit : un refus ne coûte presque rien.
    const gone = await issue(t, actor, folder);
    await f.drive.trash(t, actor, folder.nodeId);
    const full = new Error('plein');
    const admit = () => {
      throw full;
    };
    await expect(f.drive.openArchive(ticketOf(gone.url), { admit })).rejects.toBe(full);
    await f.drive.restore(t, actor, folder.nodeId);

    const next = await issue(t, actor, folder);
    await f.mdb.env.superuser.query(
      `update drive.archive_tickets set expires_at = now() - interval '1 second' where tenant_id = $1`,
      [t],
    );
    expect(await f.drive.openArchive(ticketOf(next.url))).toBeNull();
    // Les expirés s'effacent à la demande suivante, et le ticket lui-même n'est jamais écrit.
    const last = await issue(t, actor, folder);
    const { rows } = await f.mdb.env.superuser.query(
      'select * from drive.archive_tickets where tenant_id = $1',
      [t],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(ticketOf(last.url).split('.')[1]);
  });

  it('refuses a forged or foreign-prefixed ticket, a disabled account and a lost right', async () => {
    const { t, actor, folder } = await project();
    const other = await f.tenant();
    const ticket = ticketOf((await issue(t, actor, folder)).url);
    const secret = ticket.split('.')[1] ?? '';
    expect(await f.drive.openArchive('pas-un-ticket')).toBeNull();
    expect(await f.drive.openArchive(`${other.t}.${secret}`)).toBeNull();
    expect(await f.drive.openArchive(`${t}.${randomBytes(32).toString('base64url')}`)).toBeNull();
    f.disabled.add(actor.userId);
    expect(await f.drive.openArchive(ticket)).toBeNull();
    f.disabled.delete(actor.userId);
    await f.drive.trash(t, actor, folder.nodeId);
    expect(await f.drive.openArchive(ticket)).toBeNull();
  });
});
