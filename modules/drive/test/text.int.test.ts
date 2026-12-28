import { newId, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTextModule,
  DailyVolumeError,
  type DriveActor,
  FileInUseError,
  FileTooLargeError,
  MAX_TEXT_BYTES,
  NotEditableError,
  NotFoundError,
  QuotaExceededError,
  TEXT_LOCK_TTL_SECONDS,
  type TextApi,
  TextChangedError,
  TextInUseError,
} from '../src/index.ts';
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
let texts: TextApi;
const LF = { bom: false, lineEnding: 'lf' } as const;

beforeAll(async () => {
  f = await startDriveFixture();
  texts = createTextModule(f.deps);
});
afterAll(async () => {
  await f.close();
});

const rows = async <T>(query: string, params: unknown[] = []): Promise<T[]> =>
  (await f.mdb.env.superuser.query(query, params)).rows as T[];

async function note(content = 'un\n', name = 'note.md', overrides = {}) {
  const { t, actor, root } = await f.tenant(overrides);
  const { nodeId } = await uploadClean(f, t, actor, root, name, Buffer.from(content));
  return { t, actor, root, nodeId };
}

/** Donne à une autre personne un rôle sur ce fichier. */
async function other(t: TenantId, nodeId: string, relation: 'viewer' | 'editor') {
  const actor: DriveActor = { userId: newId() };
  const tuple = {
    object: { type: 'drive_node', id: nodeId },
    relation,
    subject: { type: 'user', id: actor.userId },
  } as const;
  await f.authz.writeRelations(t, [tuple]);
  return { actor, withdraw: () => f.authz.deleteRelations(t, [tuple]) };
}

async function bytesOf(t: TenantId, actor: DriveActor, nodeId: string, versionId?: string) {
  const { url } = await f.drive.issueDownload(t, actor, nodeId, versionId);
  return (
    await readAll((await f.drive.openDownload(url.split('/').at(-1) ?? '', {}))?.body ?? null)
  ).toString();
}

async function versionsOf(t: TenantId, actor: DriveActor, nodeId: string) {
  const found: string[] = [];
  for (const { versionId } of await f.drive.listVersions(t, actor, nodeId)) {
    if (versionId !== null) found.push(await bytesOf(t, actor, nodeId, versionId));
  }
  return found;
}

/** Toutes ces demandes, lancées ensemble, sont refusées ainsi. */
async function allRefused(attempts: Promise<unknown>[], check: (error: unknown) => void) {
  for (const result of await Promise.allSettled(attempts)) {
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') check(result.reason);
  }
}

const expireLock = (nodeId: string) =>
  rows(`update drive.edit_locks set expires_at = now() - interval '1 second' where node_id = $1`, [
    nodeId,
  ]);

describe('reading a text', () => {
  it('gives the text, how it was written, and who may change it', async () => {
    const { t, actor, nodeId } = await note('a\r\nb');
    const reader = await other(t, nodeId, 'viewer');
    const read = await texts.read(t, actor, nodeId);
    expect(read).toEqual({
      ...{ name: 'note.md', text: 'a\nb', format: { bom: false, lineEnding: 'crlf' } },
      ...{ convertedFrom: null, mixedLineEndings: false, damaged: false, canWrite: true },
      ...{ contentId: await blobIdOf(f, t, nodeId), heldBy: null },
    });
    expect(await texts.read(t, reader.actor, nodeId)).toMatchObject({ canWrite: false });
  });

  it('is a 404 without access, from another space, and for a folder', async () => {
    const { t, actor, root, nodeId } = await note();
    const stranger = await f.tenant();
    await allRefused(
      [
        texts.read(t, { userId: newId() }, nodeId),
        texts.read(stranger.t, stranger.actor, nodeId),
        texts.read(t, actor, root),
        texts.read(t, actor, newId()),
      ],
      (e) => {
        expect(e).toBeInstanceOf(NotFoundError);
      },
    );
  });

  it('refuses what is not a text, and what is too large', async () => {
    const { t, actor, root } = await f.tenant();
    for (const [name, bytes, refusal] of [
      ['faux.txt', Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]), NotEditableError],
      ['gros.txt', Buffer.alloc(MAX_TEXT_BYTES + 1, 'a'), FileTooLargeError],
    ] as const) {
      const { nodeId } = await uploadClean(f, t, actor, root, name, bytes);
      await expect(texts.read(t, actor, nodeId)).rejects.toBeInstanceOf(refusal);
      await expect(texts.begin(t, actor, nodeId)).rejects.toBeInstanceOf(refusal);
    }
  });

  it('opens and saves a text of the largest size, but not one that UTF-8 would make larger', async () => {
    const { t, actor, root } = await f.tenant();
    const full = Buffer.alloc(MAX_TEXT_BYTES, 'a\n');
    const { nodeId } = await uploadClean(f, t, actor, root, 'plein.txt', full);
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    const text = full.toString().replaceAll('a', 'b');
    await texts.save(t, actor, nodeId, session, { contentId, text, format: LF });
    expect((await texts.read(t, actor, nodeId)).text).toBe(text);

    const old = await uploadClean(
      f,
      t,
      actor,
      root,
      'vieux.txt',
      Buffer.alloc(MAX_TEXT_BYTES, 0xe9),
    );
    expect((await texts.read(t, actor, old.nodeId)).convertedFrom).toBe('windows-1252');
    await expect(texts.begin(t, actor, old.nodeId)).rejects.toBeInstanceOf(FileTooLargeError);
  });

  it('waits for the verdict on an upload', async () => {
    const { t, actor, root } = await f.tenant();
    const { nodeId } = await uploadFile(f.drive, t, actor, root, 'a.txt', Buffer.from('a'));
    await expect(texts.read(t, actor, nodeId)).rejects.toMatchObject({ refusal: 'scan-pending' });
  });
});

describe('a new text', () => {
  it.each([
    ['text', 'Liste', 'Liste.txt'],
    ['markdown', 'Idées', 'Idées.md'],
    ['markdown', 'LISEZMOI.MD', 'LISEZMOI.MD'],
  ] as const)(
    'is empty, has its extension, and can be written at once (%s)',
    async (kind, name, full) => {
      const { t, actor, root } = await f.tenant();
      const created = await texts.create(t, actor, root, { kind, name });
      expect(created).toMatchObject({ name: full, sizeBytes: 0 });
      const { session, contentId } = await texts.begin(t, actor, created.nodeId);
      await texts.save(t, actor, created.nodeId, session, { contentId, text: 'écrit', format: LF });
      expect(await bytesOf(t, actor, created.nodeId)).toBe('écrit');
    },
  );
});

describe('writing a text', () => {
  it('makes one version for a whole session, the text from before it', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, ...begun } = await texts.begin(t, actor, nodeId);
    let { contentId } = begun;
    for (const text of ['un', 'deux', 'trois']) {
      const saved = await texts.save(t, actor, nodeId, session, { contentId, text, format: LF });
      expect(saved.contentId).not.toBe(contentId);
      contentId = saved.contentId;
    }
    // Après une pause plus longue que le verrou, c'est toujours la même séance.
    await expireLock(nodeId);
    await texts.save(t, actor, nodeId, session, { contentId, text: 'quatre', format: LF });
    expect(await bytesOf(t, actor, nodeId)).toBe('quatre');
    expect(await versionsOf(t, actor, nodeId)).toEqual(['avant']);
    await texts.end(t, actor, nodeId, session);

    const next = await texts.begin(t, actor, nodeId);
    await texts.save(t, actor, nodeId, next.session, { ...next, text: 'cinq', format: LF });
    expect(await versionsOf(t, actor, nodeId)).toEqual(['quatre', 'avant']);
  });

  it('is analysed like any content: who may write goes on meanwhile, who may only read waits', async () => {
    const { t, actor, nodeId } = await note();
    const reader = await other(t, nodeId, 'viewer');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    const saved = await texts.save(t, actor, nodeId, session, {
      contentId,
      text: 'neuf',
      format: LF,
    });
    const [blob] = await rows(
      'select scan_status as status, origin, created_by as by from drive.blobs where blob_id = $1',
      [saved.contentId],
    );
    expect(blob).toEqual({ status: 'pending', origin: 'editor', by: actor.userId });
    expect((await texts.read(t, actor, nodeId)).text).toBe('neuf');
    await expect(texts.read(t, reader.actor, nodeId)).rejects.toMatchObject({
      refusal: 'scan-pending',
    });
    await setVerdict(f, t, saved.contentId, { status: 'clean' });
    expect((await texts.read(t, reader.actor, nodeId)).text).toBe('neuf');
    await setVerdict(f, t, saved.contentId, { status: 'infected', signature: 'Test' });
    await expect(texts.read(t, actor, nodeId)).rejects.toMatchObject({ refusal: 'file-infected' });
    await expect(
      texts.save(t, actor, nodeId, session, { ...saved, text: 'encore', format: LF }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('never replaces a content that is not the one the person started from', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    await texts.save(t, actor, nodeId, session, { contentId, text: 'un', format: LF });
    await expect(
      texts.save(t, actor, nodeId, session, { contentId, text: 'deux', format: LF }),
    ).rejects.toBeInstanceOf(TextChangedError);
    expect(await bytesOf(t, actor, nodeId)).toBe('un');
  });

  it('writes one of two texts sent together from the same content, never both', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    const results = await Promise.allSettled(
      ['un', 'deux'].map((text) =>
        texts.save(t, actor, nodeId, session, { contentId, text, format: LF }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost?.reason).toBeInstanceOf(TextChangedError);
    const kept = results[0]?.status === 'fulfilled' ? 'un' : 'deux';
    expect(await bytesOf(t, actor, nodeId)).toBe(kept);
  });

  it('refuses what would no more be a text, or too large, and keeps the file', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    for (const [text, refusal] of [
      ['\0', NotEditableError],
      ['é'.repeat(MAX_TEXT_BYTES / 2 + 1), FileTooLargeError],
    ] as const) {
      await expect(
        texts.save(t, actor, nodeId, session, { contentId, text, format: LF }),
      ).rejects.toBeInstanceOf(refusal);
    }
    expect(await bytesOf(t, actor, nodeId)).toBe('avant');
  });

  it('refuses a damaged text: it would lose bytes', async () => {
    const { t, actor, root } = await f.tenant();
    const bytes = Buffer.concat([Buffer.from('été à Noël '), Buffer.from([0xff])]);
    const { nodeId } = await uploadClean(f, t, actor, root, 'abîmé.txt', bytes);
    expect((await texts.read(t, actor, nodeId)).damaged).toBe(true);
    await expect(texts.begin(t, actor, nodeId)).rejects.toBeInstanceOf(NotEditableError);
  });

  it('never writes over a content that is not a text, even when asked by its identifier', async () => {
    const { t, actor, root, nodeId } = await note();
    const { session } = await texts.begin(t, actor, nodeId);
    const word = Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]);
    const placed = await uploadClean(f, t, actor, root, 'autre.docx', word);
    const contentId = await blobIdOf(f, t, placed.nodeId);
    // Le contenu d'un document Word mis sous la séance, comme le ferait un remplacement.
    await rows('update drive.nodes set blob_id = $1, size_bytes = 8 where node_id = $2', [
      contentId,
      nodeId,
    ]);
    await expect(
      texts.save(t, actor, nodeId, session, { contentId, text: 'x', format: LF }),
    ).rejects.toBeInstanceOf(NotEditableError);
  });

  it.each([
    ['the space', { storageGb: 2 ** -20 }, 5_000, QuotaExceededError],
    // Deux fois le volume du jour, comme pour un document Office (D-121).
    ['twice the volume of the day', { uploadGbPerDay: 2 ** -20 }, 2_100, DailyVolumeError],
  ] as const)('respects %s', async (_, limits, size, refusal) => {
    const { t, actor, nodeId } = await note('a', 'a.txt', limits);
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    await expect(
      texts.save(t, actor, nodeId, session, { contentId, text: 'b'.repeat(size), format: LF }),
    ).rejects.toBeInstanceOf(refusal);
    const [usage] = await rows<{ reserved: string }>(
      'select reserved_bytes::text as reserved from drive.usage where tenant_id = $1',
      [t],
    );
    expect(usage?.reserved).toBe('0');
    await texts.save(t, actor, nodeId, session, { contentId, text: 'b', format: LF });
  });
});

describe('one person at a time', () => {
  it('says who writes, lets the others read, and frees the file at the end', async () => {
    const { t, actor, root, nodeId } = await note();
    const carol = await other(t, nodeId, 'editor');
    const { session } = await texts.begin(t, carol.actor, nodeId);
    expect((await texts.read(t, actor, nodeId)).heldBy).toEqual({ userId: carol.actor.userId });
    await expect(texts.begin(t, actor, nodeId, { take: true })).rejects.toMatchObject({
      ...{ name: 'TextInUseError', holderId: carol.actor.userId },
    });
    await expect(f.drive.trash(t, actor, nodeId)).rejects.toBeInstanceOf(FileInUseError);
    await texts.end(t, carol.actor, nodeId, session);
    expect((await texts.read(t, actor, nodeId)).heldBy).toBeNull();
    await expect(texts.renew(t, carol.actor, nodeId, session)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await texts.begin(t, actor, nodeId);
    expect(root).toBeDefined();
  });

  it('gives the file back when nothing renews it, but not while something does', async () => {
    const { t, actor, nodeId } = await note();
    const carol = await other(t, nodeId, 'editor');
    const { session, contentId } = await texts.begin(t, carol.actor, nodeId);
    await rows(`update drive.edit_locks set expires_at = now() + interval '5 seconds'`);
    expect(await texts.renew(t, carol.actor, nodeId, session)).toEqual({ contentId });
    const [left] = await rows<{ s: number }>(
      'select extract(epoch from expires_at - now())::int as s from drive.edit_locks where node_id = $1',
      [nodeId],
    );
    expect(Math.abs((left?.s ?? 0) - TEXT_LOCK_TTL_SECONDS)).toBeLessThan(20);
    await expireLock(nodeId);
    const mine = await texts.begin(t, actor, nodeId);
    // Carol revient : quelqu'un d'autre écrit, son texte ne passe pas par-dessus.
    await allRefused(
      [
        texts.renew(t, carol.actor, nodeId, session),
        texts.save(t, carol.actor, nodeId, session, { contentId, text: 'x', format: LF }),
      ],
      (e) => {
        expect(e).toMatchObject({ holderId: actor.userId });
      },
    );
    await texts.save(t, actor, nodeId, mine.session, { ...mine, text: 'y', format: LF });
    await texts.end(t, actor, nodeId, mine.session);
    await expect(
      texts.save(t, carol.actor, nodeId, session, { contentId, text: 'x', format: LF }),
    ).rejects.toBeInstanceOf(TextChangedError);
  });

  it('lets the same person take it from another device, not by surprise', async () => {
    const { t, actor, nodeId } = await note();
    const first = await texts.begin(t, actor, nodeId);
    await expect(texts.begin(t, actor, nodeId)).rejects.toBeInstanceOf(TextInUseError);
    const second = await texts.begin(t, actor, nodeId, { take: true });
    await expect(texts.renew(t, actor, nodeId, first.session)).rejects.toBeInstanceOf(
      TextInUseError,
    );
    // La première page se ferme : elle ne libère pas la seconde.
    await texts.end(t, actor, nodeId, first.session);
    expect((await texts.read(t, actor, nodeId)).heldBy).not.toBeNull();
    await expect(texts.renew(t, actor, nodeId, second.session)).resolves.toBeDefined();
  });

  it('frees the file at once when the sharing is withdrawn', async () => {
    const { t, actor, nodeId } = await note();
    const carol = await other(t, nodeId, 'editor');
    // Une séance oubliée du propriétaire ne garde pas le verrou de quelqu'un d'autre.
    await texts.begin(t, actor, nodeId);
    await expireLock(nodeId);
    await texts.begin(t, carol.actor, nodeId);
    await f.drive.unshare(t, actor, nodeId, { type: 'user', id: carol.actor.userId });
    expect((await texts.read(t, actor, nodeId)).heldBy).toBeNull();
    await texts.begin(t, actor, nodeId);
  });

  it('writes nothing over a version restored, nor into the trash, after the lock has lapsed', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    const saved = await texts.save(t, actor, nodeId, session, {
      ...{ contentId, text: 'après', format: LF },
    });
    const version = (await f.drive.listVersions(t, actor, nodeId)).at(-1)?.versionId ?? '';
    await setVerdict(f, t, saved.contentId, { status: 'clean' });
    await expect(f.drive.restoreVersion(t, actor, nodeId, version)).rejects.toBeInstanceOf(
      FileInUseError,
    );
    await expireLock(nodeId);
    await f.drive.restoreVersion(t, actor, nodeId, version);
    const late = { ...saved, text: 'tard', format: LF };
    await expect(texts.save(t, actor, nodeId, session, late)).rejects.toBeInstanceOf(NotFoundError);
    expect(await bytesOf(t, actor, nodeId)).toBe('avant');

    const again = await texts.begin(t, actor, nodeId);
    await expireLock(nodeId);
    await f.drive.trash(t, actor, nodeId);
    await expect(
      texts.save(t, actor, nodeId, again.session, { ...again, text: 'tard', format: LF }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('goes on after another device wrote, from the text read again, and keeps that one', async () => {
    const { t, actor, nodeId } = await note('avant');
    const write = (session: string, contentId: string, text: string) =>
      texts.save(t, actor, nodeId, session, { contentId, text, format: LF });
    const pc = await texts.begin(t, actor, nodeId);
    await write(pc.session, pc.contentId, 'pc');
    const phone = await texts.begin(t, actor, nodeId, { take: true });
    await write(phone.session, phone.contentId, 'téléphone');
    await texts.end(t, actor, nodeId, phone.session);
    const { contentId } = await texts.renew(t, actor, nodeId, pc.session);
    const { contentId: next } = await write(pc.session, contentId, 'pc encore');
    await write(pc.session, next, 'pc enfin');
    expect(await versionsOf(t, actor, nodeId)).toEqual(['téléphone', 'pc', 'avant']);
  });

  it('says that the content in place is its own, when the answer was lost', async () => {
    const { t, actor, nodeId } = await note('avant');
    const { session, contentId } = await texts.begin(t, actor, nodeId);
    const input = { contentId, text: 'un', format: LF };
    const saved = await texts.save(t, actor, nodeId, session, input);
    await expect(texts.save(t, actor, nodeId, session, input)).rejects.toMatchObject({
      ...{ name: 'TextChangedError', writtenId: saved.contentId },
    });
  });

  it('is taken once when two people begin together', async () => {
    const { t, actor, nodeId } = await note();
    const carol = await other(t, nodeId, 'editor');
    const results = await Promise.allSettled([
      texts.begin(t, actor, nodeId),
      texts.begin(t, carol.actor, nodeId),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
});

describe('rights', () => {
  it('lets nobody write who may only read', async () => {
    const { t, nodeId } = await note();
    const reader = await other(t, nodeId, 'viewer');
    await expect(texts.begin(t, reader.actor, nodeId)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('stops a session whose right is gone, or whose account is off', async () => {
    const { t, nodeId } = await note();
    const carol = await other(t, nodeId, 'editor');
    const { session, contentId } = await texts.begin(t, carol.actor, nodeId);
    const refused = async () => {
      await allRefused(
        [
          texts.renew(t, carol.actor, nodeId, session),
          texts.save(t, carol.actor, nodeId, session, { contentId, text: 'x', format: LF }),
        ],
        (e) => {
          expect(e).toBeInstanceOf(NotFoundError);
        },
      );
    };
    f.disabled.add(carol.actor.userId);
    await refused();
    f.disabled.delete(carol.actor.userId);
    await texts.renew(t, carol.actor, nodeId, session);
    await carol.withdraw();
    await refused();
  });

  it('keeps a session to its file, its space and its editor', async () => {
    const a = await note();
    const second = await uploadClean(f, a.t, a.actor, a.root, 'b.txt', Buffer.from('b'));
    const { session, contentId } = await texts.begin(a.t, a.actor, a.nodeId);
    const b = await f.tenant();
    const moved = `${b.t}.${session.split('.')[1] ?? ''}`;
    // Une collègue qui peut modifier ce fichier, avec la séance d'une autre personne.
    const { actor: carol } = await other(a.t, a.nodeId, 'editor');
    await allRefused(
      [
        texts.renew(a.t, a.actor, second.nodeId, session),
        texts.renew(a.t, a.actor, a.nodeId, moved),
        texts.renew(b.t, b.actor, a.nodeId, moved),
        texts.renew(b.t, b.actor, a.nodeId, session),
        texts.renew(a.t, carol, a.nodeId, session),
        texts.save(a.t, carol, a.nodeId, session, { contentId, text: 'x', format: LF }),
        texts.renew(a.t, a.actor, a.nodeId, 'n’importe quoi'),
        texts.save(a.t, a.actor, a.nodeId, moved, { contentId, text: 'x', format: LF }),
      ],
      (e) => {
        expect(e).toBeInstanceOf(NotFoundError);
      },
    );
    // Ni la rendre à sa place.
    await texts.end(a.t, carol, a.nodeId, session);
    await texts.renew(a.t, a.actor, a.nodeId, session);
    // Ni l'éditeur Office avec cette séance, ni l'inverse.
    const office = f.makeOffice();
    expect(await office.resolve(session, a.nodeId)).toBeNull();
    const zip = Buffer.from([0x50, 0x4b, 3, 4, 0, 0]);
    const word = await uploadClean(f, a.t, a.actor, a.root, 'w.docx', zip);
    const { accessToken } = await office.open(a.t, a.actor, word.nodeId);
    await expect(texts.renew(a.t, a.actor, word.nodeId, accessToken)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('keeps only a hash of the session', async () => {
    const { t, actor, nodeId } = await note();
    const { session } = await texts.begin(t, actor, nodeId);
    const secret = session.split('.')[1] ?? '';
    const found = await rows<{ row: string }>(
      `select row_to_json(e)::text as row from drive.edit_tokens e
       union all select row_to_json(l)::text from drive.edit_locks l`,
    );
    expect(found.length).toBeGreaterThan(1);
    expect(found.some(({ row }) => row.includes(secret))).toBe(false);
  });
});
