import { randomBytes } from 'node:crypto';
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { newId, type TenantId } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  BlobNotFoundError,
  BLOBS_DISCARDED,
  type BlobStorage,
  createDriveHandlers,
  createOfficeModule,
  createOfficeRevocation,
  DailyVolumeError,
  type DriveActor,
  EDIT_TOKEN_TTL_SECONDS,
  FileInUseError,
  FileTooLargeError,
  InvalidNameError,
  LOCK_TTL_SECONDS,
  MAX_EDITABLE_BYTES,
  MAX_OPEN_UPLOADS,
  NameTakenError,
  NotEditableError,
  NotFoundError,
  type OfficeApi,
  type OfficeSession,
  QuotaExceededError,
  RevocationIncompleteError,
  StaleSessionError,
  UploadSizeMismatchError,
} from '../src/index.ts';
import { readZip } from './zip.ts';
import {
  BUCKET,
  type DriveFixture,
  readAll,
  startDriveFixture,
  streamOf,
  uploadClean,
} from './support.ts';

let f: DriveFixture;
let office: OfficeApi;

beforeAll(async () => {
  f = await startDriveFixture();
  office = f.makeOffice();
});

afterAll(async () => {
  await f.close();
});

/** Un document plausible : signature ZIP, puis des octets quelconques. */
const docx = (size = 40): Buffer =>
  Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(size - 4)]);

async function rows<T>(query: string, params: unknown[] = []): Promise<T[]> {
  return (await f.mdb.env.superuser.query(query, params)).rows as T[];
}

async function openSession(t: TenantId, actor: DriveActor, nodeId: string): Promise<OfficeSession> {
  const { accessToken } = await office.open(t, actor, nodeId);
  const s = await office.resolve(accessToken, nodeId);
  if (s === null) throw new Error('session attendue');
  return s;
}

/** Un document d'Alice et une session d'édition. */
async function document(storageGb?: number) {
  const { t, actor, root } = await f.tenant(storageGb === undefined ? {} : { storageGb });
  const original = docx();
  const { nodeId } = await uploadClean(f, t, actor, root, 'note.docx', original);
  return { t, actor, root, nodeId, original, s: await openSession(t, actor, nodeId) };
}

const save = (s: OfficeSession, lockId: string, bytes: Buffer, o = office, size = bytes.length) =>
  o.save(s, lockId, streamOf(bytes), size);

/** Verrou, enregistrement, déverrouillage : une session de Collabora. */
async function cycle(s: OfficeSession, bytes = docx()): Promise<void> {
  const lockId = newId();
  expect(await office.lock(s, lockId)).toEqual({ ok: true });
  try {
    expect(await save(s, lockId, bytes)).toMatchObject({ ok: true });
  } finally {
    await office.unlock(s, lockId);
  }
}

async function bytesOf(t: TenantId, actor: DriveActor, nodeId: string, versionId?: string) {
  const { url } = await f.drive.issueDownload(t, actor, nodeId, versionId);
  return readAll((await f.drive.openDownload(url.split('/').at(-1) ?? '', {}))?.body ?? null);
}

const versionsOf = async (t: TenantId, actor: DriveActor, nodeId: string) =>
  (await f.drive.listVersions(t, actor, nodeId)).filter((v) => v.versionId !== null);

/** Le contenu d'origine est encore une version de ce fichier. */
async function hasVersion(t: TenantId, actor: DriveActor, nodeId: string, bytes: Buffer) {
  for (const v of await versionsOf(t, actor, nodeId)) {
    if ((await bytesOf(t, actor, nodeId, v.versionId ?? '')).equals(bytes)) return true;
  }
  return false;
}

const expireLock = (nodeId: string) =>
  rows(`update drive.edit_locks set expires_at = now() - interval '1 second' where node_id = $1`, [
    nodeId,
  ]);

/**
 * Rien ne reste d'un enregistrement refusé : aucune réserve, aucun objet S3 sans contenu enregistré,
 * et l'espace utilisé vaut la somme des contenus.
 */
async function expectClean(t: TenantId): Promise<void> {
  const [usage] = await rows<{ used: string; reserved: string; blobs: string; uploads: number }>(
    `select used_bytes::text as used, reserved_bytes::text as reserved,
            (select coalesce(sum(size_bytes), 0)::text from drive.blobs where tenant_id = $1) as blobs,
            (select count(*)::int from drive.uploads where tenant_id = $1) as uploads
       from drive.usage where tenant_id = $1`,
    [t],
  );
  expect(usage).toEqual({ used: usage?.blobs, reserved: '0', blobs: usage?.blobs, uploads: 0 });
  // Les contenus libérés attendent le worker : leur effacement est publié.
  const { Contents = [] } = await f.client.send(
    new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }),
  );
  const known = await rows<{ id: string }>(
    `select blob_id::text as id from drive.blobs where tenant_id = $1
     union select jsonb_array_elements_text(payload->'blobIds') from drive.outbox where tenant_id = $1`,
    [t],
  );
  const ids = new Set(known.map((k) => k.id));
  expect(Contents.filter((o) => !ids.has(o.Key?.split('/').at(-1) ?? ''))).toEqual([]);
}

/** Stockage qui retient chaque envoi une fois l'objet écrit, jusqu'à ce que le test le libère. */
function heldStorage() {
  const waiting: ((release: () => void) => void)[] = [];
  const storage: BlobStorage = {
    get: (...a) => f.storage.get(...a),
    delete: (...a) => f.storage.delete(...a),
    abortUploads: (...a) => f.storage.abortUploads(...a),
    async put(...a) {
      const stored = await f.storage.put(...a);
      await new Promise<void>((release) => {
        waiting.shift()?.(release);
      });
      return stored;
    },
  };
  /** Résolue quand le prochain envoi est entier dans S3 et attend ; rend de quoi le libérer. */
  const next = () =>
    new Promise<() => void>((resolve) => {
      waiting.push(resolve);
    });
  return { storage, next };
}

const openBlockers = new Set<() => Promise<void>>();

/**
 * Retient des lignes ou un verrou consultatif (`query`) dans une transaction à part, jusqu'à `end`.
 * `waiting(n)` attend que n requêtes soient bloquées dans la base.
 */
async function blocker(query: string, params: unknown[]) {
  const client = await f.mdb.env.superuser.connect();
  await client.query('begin');
  const end = async () => {
    if (!openBlockers.delete(end)) return;
    await client.query('commit');
    client.release();
  };
  openBlockers.add(end);
  await client.query(query, params);
  return {
    waiting: (n: number) =>
      expect
        .poll(
          async () =>
            (
              await rows<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
              )
            )[0]?.n,
          { timeout: 4_000, interval: 20 },
        )
        .toBe(n),
    end,
  };
}

// Un test en échec ne doit pas laisser les suivants attendre ses verrous.
afterEach(async () => {
  for (const end of [...openBlockers]) await end();
});

const blockTree = (root: string) =>
  blocker(`select pg_advisory_xact_lock(hashtext('drive.tree'), hashtext($1))`, [root]);

const lastSaveSeq = async () =>
  (await rows<{ n: string }>(`select last_value::text as n from drive.save_order`))[0]?.n;

describe('opening an editing session', () => {
  it('returns the editor address without the token, and stores only its hash', async () => {
    const { t, actor, nodeId } = await document();
    const before = Date.now();
    const { action, accessToken, expiresAt } = await office.open(t, actor, nodeId);
    expect(action).toBe(
      `https://office.newgate.test/browser/38e5d6ebeb/cool.html?WOPISrc=${encodeURIComponent(
        `http://core.test:3000/wopi/files/${nodeId}`,
      )}`,
    );
    const secret = accessToken.split('.')[1] ?? '';
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
    const ttl = (Date.parse(expiresAt) - before) / 1000;
    expect(Math.abs(ttl - EDIT_TOKEN_TTL_SECONDS)).toBeLessThan(30);
    const tables = await rows<{ name: string }>(
      `select table_name as name from information_schema.tables where table_schema = 'drive'`,
    );
    for (const { name } of tables) {
      const [found] = await rows<{ n: number }>(
        `select count(*)::int as n from drive."${name}" r where r::text like '%' || $1 || '%'
            or r::text like '%' || $2 || '%'`,
        [secret, Buffer.from(accessToken).toString('hex')],
      );
      expect(found?.n, name).toBe(0);
    }
  });

  it('tells until when an interrupted session still holds the file, and only then', async () => {
    const { t, actor, nodeId, s } = await document();
    expect(await office.open(t, actor, nodeId)).not.toHaveProperty('lockedUntil');
    await office.lock(s, 'L');
    const [stored] = await rows<{ at: Date }>(
      `select expires_at as at from drive.edit_locks where node_id = $1`,
      [nodeId],
    );
    const { lockedUntil } = await office.open(t, actor, nodeId);
    expect(lockedUntil).toBe(stored?.at.toISOString());
    const ttl = (Date.parse(lockedUntil ?? '') - Date.now()) / 1000;
    expect(Math.abs(ttl - LOCK_TTL_SECONDS)).toBeLessThan(30);
    // Ouvrir ne touche pas au verrou : il se prolonge ou s'efface comme avant.
    expect(await office.getLock(s)).toBe('L');
    await expireLock(nodeId);
    expect(await office.open(t, actor, nodeId)).not.toHaveProperty('lockedUntil');
  });

  it('tells every opening that the last save was refused, until one succeeds (O6)', async () => {
    const { t, actor, nodeId, s } = await document();
    const told = async () => (await office.open(t, actor, nodeId)).refusedSave;
    await office.lock(s, 'L');
    expect(await told()).toBeUndefined();
    await expect(save(s, 'L', Buffer.from('{\\rtf1 texte}'))).rejects.toThrow();
    await office.noteRefusal(s, 'L', await office.startSave(s));
    expect(await told()).toBe(true);
    // Le verrou se prolonge et change de nom sans oublier le refus.
    await office.refreshLock(s, 'L');
    await office.lock(s, 'L2', 'L');
    expect(await told()).toBe(true);
    await save(s, 'L2', docx());
    expect(await told()).toBeUndefined();
    // Seul le porteur du verrou le note, et jamais une session de lecture.
    await office.noteRefusal(s, 'autre', await office.startSave(s));
    await office.noteRefusal({ ...s, canWrite: false }, 'L2', await office.startSave(s));
    expect(await told()).toBeUndefined();
    // Un envoi lent, refusé après un envoi plus récent réussi, ne dit rien du texte actuel.
    const slow = await office.startSave(s);
    await save(s, 'L2', docx());
    await office.noteRefusal(s, 'L2', slow);
    expect(await told()).toBeUndefined();
    await office.noteRefusal(s, 'L2', await office.startSave(s));
    expect(await told()).toBe(true);
    // Un verrou expiré ne retient plus aucun texte.
    await expireLock(nodeId);
    expect(await told()).toBeUndefined();
    await office.lock(s, 'L2');
    expect(await told()).toBeUndefined();
  });

  it('names the file by its stored identifier, whatever the case received', async () => {
    const { t, actor, nodeId } = await document();
    const { action, accessToken } = await office.open(t, actor, nodeId.toUpperCase());
    const source = new URL(action).searchParams.get('WOPISrc') ?? '';
    expect(source).toBe(`http://core.test:3000/wopi/files/${nodeId}`);
    expect(await office.resolve(accessToken, source.split('/').at(-1) ?? '')).not.toBeNull();
  });

  it('continues the query announced by the editor', async () => {
    const { t, actor, nodeId } = await document();
    const other = createOfficeModule({
      db: f.mdb.open('drive'),
      authz: f.authz,
      tenancy: { getEntitlements: () => Promise.reject(new Error('inutile')) },
      identity: {
        isActive: () => Promise.resolve(true),
        hasGroup: () => Promise.resolve(false),
      },
      storage: f.storage,
      maxUploadBytes: 1,
      discovery: { editPath: () => Promise.resolve('/browser/38e5d6ebeb/cool.html?a=1') },
      editorUrl: 'https://office.newgate.test/',
      wopiUrl: 'http://core.test:3000/',
    });
    expect((await other.open(t, actor, nodeId)).action).toMatch(
      /^https:\/\/office\.newgate\.test\/browser\/38e5d6ebeb\/cool\.html\?a=1&WOPISrc=http%3A%2F%2Fcore\.test%3A3000%2Fwopi/,
    );
  });

  it('refuses other formats, folders, files that are not ZIP archives and large files', async () => {
    const { t, actor, root, nodeId } = await document();
    const refuse = (id: string) =>
      expect(office.open(t, actor, id)).rejects.toBeInstanceOf(NotEditableError);
    for (const name of ['a.doc', 'a.docm', 'a.txt', 'docx']) {
      await refuse((await uploadClean(f, t, actor, root, name, docx())).nodeId);
    }
    await refuse((await f.drive.createFolder(t, actor, root, 'Dossier.docx')).nodeId);
    await refuse(root);
    // Un ancien format ou un RTF simplement renommé n'atteint pas l'éditeur.
    const fake = await uploadClean(f, t, actor, root, 'x.rtf', Buffer.from('{\\rtf1 texte}'));
    await f.drive.updateNode(t, actor, fake.nodeId, { name: 'x.docx' });
    await refuse(fake.nodeId);
    await refuse((await uploadClean(f, t, actor, root, 'y.docx', Buffer.alloc(0))).nodeId);
    const resize = (size: number) =>
      rows(`update drive.nodes set size_bytes = $2 where node_id = $1`, [nodeId, size]);
    await resize(MAX_EDITABLE_BYTES + 1);
    await refuse(nodeId);
    await resize(MAX_EDITABLE_BYTES);
    await expect(office.open(t, actor, nodeId)).resolves.toBeDefined();
  });

  it('hides the file, and the lock it holds, from another member and another tenant', async () => {
    const { t, nodeId, s } = await document();
    await office.lock(s, 'L');
    const bob = await f.tenant();
    for (const [tenant, actor] of [
      [t, { userId: newId() }],
      [bob.t, bob.actor],
    ] as const) {
      await expect(office.open(tenant, actor, nodeId)).rejects.toBeInstanceOf(NotFoundError);
    }
    await assertRlsCoverage(f.mdb.env.superuser, 'drive');
  });

  it('erases expired tokens and locks at the next opening', async () => {
    const { t, actor, nodeId, s } = await document();
    await office.lock(s, 'L1');
    await rows(`update drive.edit_tokens set expires_at = now() where tenant_id = $1`, [t]);
    await expireLock(nodeId);
    await office.open(t, actor, nodeId);
    const count = (table: string) =>
      rows<{ n: number }>(`select count(*)::int as n from drive.${table} where tenant_id = $1`, [
        t,
      ]);
    expect(await count('edit_tokens')).toEqual([{ n: 1 }]);
    expect(await count('edit_locks')).toEqual([{ n: 0 }]);
  });
});

describe('resolving a token', () => {
  it('gives the session back, without the token', async () => {
    const { t, actor, nodeId } = await document();
    const { accessToken } = await office.open(t, actor, nodeId);
    const s = await office.resolve(accessToken, nodeId);
    expect(s).toEqual({
      tenantId: t,
      userId: actor.userId,
      nodeId,
      canWrite: true,
      tokenHash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
    });
    expect(accessToken).not.toContain(s?.tokenHash);
  });

  it('refuses a disabled account, a lost right, an expired token and the token of another file', async () => {
    const { t, actor, root, nodeId } = await document();
    const other = await uploadClean(f, t, actor, root, 'autre.docx', docx());
    const { accessToken } = await office.open(t, actor, nodeId);
    const alive = async () => (await office.resolve(accessToken, nodeId)) !== null;
    expect(await alive()).toBe(true);

    expect(await office.resolve(accessToken, other.nodeId)).toBeNull();
    expect(await office.resolve('inconnu', nodeId)).toBeNull();
    // Bien formé, mais l'UUID nul n'est pas un tenant.
    const nil = '00000000-0000-0000-0000-000000000000';
    expect(await office.resolve(`${nil}.${accessToken.split('.')[1] ?? ''}`, nodeId)).toBeNull();
    expect(
      await office.resolve(`${newId()}.${accessToken.split('.')[1] ?? ''}`, nodeId),
    ).toBeNull();

    f.disabled.add(actor.userId);
    expect(await alive()).toBe(false);
    f.disabled.delete(actor.userId);

    const tuple = (relation: 'owner' | 'viewer') => ({
      object: { type: 'drive_node', id: root },
      relation,
      subject: { type: 'user', id: actor.userId },
    });
    await f.authz.deleteRelations(t, [tuple('owner')]);
    expect(await alive()).toBe(false);
    // Droit réduit à la lecture : le jeton d'écriture ne vaut plus.
    await f.authz.writeRelations(t, [tuple('viewer')]);
    expect(await alive()).toBe(false);
    const readOnly = await openSession(t, actor, nodeId);
    expect(readOnly.canWrite).toBe(false);
    expect(await office.getLock(readOnly)).toBe('');
    await expect(office.lock(readOnly, 'L')).rejects.toBeInstanceOf(NotFoundError);
    await expect(save(readOnly, '', docx())).rejects.toBeInstanceOf(NotFoundError);
    // Se dire autorisé ne suffit pas : le droit est relu.
    await expect(office.lock({ ...readOnly, canWrite: true }, 'L')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await f.authz.writeRelations(t, [tuple('owner')]);
    expect(await alive()).toBe(true);

    await f.drive.trash(t, actor, nodeId);
    expect(await alive()).toBe(false);
    await f.drive.restore(t, actor, nodeId);

    await rows(`update drive.edit_tokens set expires_at = now() where tenant_id = $1`, [t]);
    expect(await alive()).toBe(false);
  });

  it('reads the file and its description', async () => {
    const { t, actor, nodeId, s, original } = await document();
    const info = await office.info(s);
    expect(info).toMatchObject({ name: 'note.docx', sizeBytes: 40, ownerId: actor.userId });
    const content = await office.read(s);
    expect([content.blobId, content.sizeBytes]).toEqual([info.blobId, 40]);
    expect((await readAll(content.body)).equals(original)).toBe(true);
    await f.drive.trash(t, actor, nodeId);
    await expect(office.info(s)).rejects.toBeInstanceOf(NotFoundError);
    await expect(office.read(s)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('staying in an open document', () => {
  it('ends with the right or the account, not with the token nor with the trash', async () => {
    const { t, actor, root, nodeId, s } = await document();
    const readOnly = { ...s, canWrite: false };
    const stay = async () => [await office.mayStay(s), await office.mayStay(readOnly)];
    expect(await stay()).toEqual([true, true]);

    // Le texte ouvert peut encore être copié : l'enregistrement, lui, est refusé ailleurs.
    await rows(`delete from drive.edit_tokens where tenant_id = $1`, [t]);
    expect(await stay()).toEqual([true, true]);
    await f.drive.trash(t, actor, nodeId);
    expect(await stay()).toEqual([true, true]);
    await f.drive.restore(t, actor, nodeId);

    f.disabled.add(actor.userId);
    expect(await stay()).toEqual([false, false]);
    f.disabled.delete(actor.userId);

    const tuple = (relation: 'owner' | 'viewer') => ({
      object: { type: 'drive_node', id: root },
      relation,
      subject: { type: 'user', id: actor.userId },
    });
    await f.authz.deleteRelations(t, [tuple('owner')]);
    expect(await stay()).toEqual([false, false]);
    // Réduit à la lecture : l'éditeur ouvert en écriture se ferme, celui du lecteur reste.
    await f.authz.writeRelations(t, [tuple('viewer')]);
    expect(await stay()).toEqual([false, true]);
    await f.authz.writeRelations(t, [tuple('owner')]);

    await f.drive.trash(t, actor, nodeId);
    await f.drive.emptyTrash(t, actor);
    expect(await stay()).toEqual([false, false]);
  });
});

describe('reading a content that is being replaced', () => {
  /** Stockage où un enregistrement efface le contenu juste avant chacune des `times` premières lectures. */
  async function racing(times: number) {
    const d = await document();
    await office.lock(d.s, 'L1');
    await save(d.s, 'L1', docx());
    let left = times;
    let last: Buffer | undefined;
    const storage: BlobStorage = {
      put: (...a) => f.storage.put(...a),
      delete: (...a) => f.storage.delete(...a),
      abortUploads: (...a) => f.storage.abortUploads(...a),
      async get(key, range) {
        if (left > 0) {
          left -= 1;
          last = docx(60 + left);
          await save(d.s, 'L1', last);
          await f.storage.delete(key);
        }
        return f.storage.get(key, range);
      },
    };
    return { ...d, office: f.makeOffice({ storage }), last: () => last ?? Buffer.alloc(0) };
  }

  it('reads the new content instead, when opening and when reading', async () => {
    const opened = await racing(1);
    await expect(opened.office.open(opened.t, opened.actor, opened.nodeId)).resolves.toBeDefined();
    const r = await racing(1);
    const content = await r.office.read(r.s);
    expect((await readAll(content.body)).equals(r.last())).toBe(true);
    expect([content.blobId, content.sizeBytes]).toEqual([
      (await office.info(r.s)).blobId,
      r.last().length,
    ]);
  });

  it('reads again when the content goes away between its row and its analysis status', async () => {
    for (const use of ['open', 'read'] as const) {
      const d = await document();
      await office.lock(d.s, 'L1');
      await save(d.s, 'L1', docx());
      const real = f.mdb.open('drive');
      let saves = 0;
      // Un enregistrement remplace et efface le contenu juste avant la première lecture de son statut.
      const db: typeof real = {
        ...real,
        withTenant: (t, fn) =>
          real.withTenant(t, (tx) =>
            fn(
              new Proxy(tx, {
                get(target, key) {
                  const value: unknown = Reflect.get(target, key, target);
                  if (key !== 'execute' || typeof value !== 'function') return value;
                  return async (query: { queryChunks: unknown[] }) => {
                    if (saves === 0 && JSON.stringify(query.queryChunks).includes('scan_status')) {
                      saves += 1;
                      await save(d.s, 'L1', docx(70));
                    }
                    return value.call(target, query) as unknown;
                  };
                },
              }),
            ),
          ),
      };
      const racy = f.makeOffice({ db });
      await expect(
        use === 'open' ? racy.open(d.t, d.actor, d.nodeId) : racy.read(d.s),
        use,
      ).resolves.toBeDefined();
      expect(saves).toBe(1);
    }
  });

  it('tries only once more', async () => {
    const r = await racing(2);
    await expect(r.office.read(r.s)).rejects.toBeInstanceOf(BlobNotFoundError);
  });
});

describe('locks', () => {
  it('follows the WOPI rules', async () => {
    const { nodeId, s } = await document();
    const no = (currentLock: string) => ({ ok: false, currentLock });
    expect(await office.getLock(s)).toBe('');
    expect(await office.refreshLock(s, 'A')).toEqual(no(''));
    expect(await office.unlock(s, 'A')).toEqual(no(''));
    expect(await office.lock(s, 'B', 'A')).toEqual(no(''));
    expect(await office.lock(s, 'A')).toEqual({ ok: true });
    expect(await office.lock(s, 'A')).toEqual({ ok: true });
    expect(await office.lock(s, 'B')).toEqual(no('A'));
    expect(await office.refreshLock(s, 'B')).toEqual(no('A'));
    expect(await office.unlock(s, 'B')).toEqual(no('A'));
    expect(await office.getLock(s)).toBe('A');
    expect(await office.lock(s, 'B', 'X')).toEqual(no('A'));
    expect(await office.lock(s, 'B', 'A')).toEqual({ ok: true });
    expect(await office.getLock(s)).toBe('B');

    const left = async () =>
      (
        await rows<{ s: number }>(
          `select extract(epoch from expires_at - now())::int as s from drive.edit_locks where node_id = $1`,
          [nodeId],
        )
      )[0]?.s ?? 0;
    expect(Math.abs((await left()) - LOCK_TTL_SECONDS)).toBeLessThan(30);
    await rows(`update drive.edit_locks set expires_at = now() + interval '20 seconds'`);
    expect(await office.refreshLock(s, 'B')).toEqual({ ok: true });
    expect(Math.abs((await left()) - LOCK_TTL_SECONDS)).toBeLessThan(30);

    await expireLock(nodeId);
    expect(await office.getLock(s)).toBe('');
    expect(await office.refreshLock(s, 'B')).toEqual(no(''));
    expect(await office.lock(s, 'C')).toEqual({ ok: true });
    expect(await office.unlock(s, 'C')).toEqual({ ok: true });
    expect(await office.getLock(s)).toBe('');
    await office.lock(s, 'é'.repeat(1024));
    await expect(office.lock(s, 'x'.repeat(1025))).rejects.toThrow();
  });

  it('is seen expired when it expires while the operation waits for the tree', async () => {
    const { t, actor, root, nodeId, s } = await document();
    const during = async <R>(operation: () => Promise<R>): Promise<R> => {
      await office.lock(s, 'L1');
      const tree = await blockTree(root);
      const pending = operation();
      await tree.waiting(1);
      // Après le début de la transaction en attente : now() y vaut encore une heure d'avant.
      await rows(`update drive.edit_locks set expires_at = clock_timestamp() where node_id = $1`, [
        nodeId,
      ]);
      await tree.end();
      return pending;
    };
    const none = { ok: false, currentLock: '' };
    expect(await during(() => office.refreshLock(s, 'L1'))).toEqual(none);
    expect(await during(() => save(s, 'L1', docx()))).toEqual(none);
    await during(() => f.drive.trash(t, actor, nodeId));
  });

  it('is taken once when asked for twice at the same time', async () => {
    const { t, actor, nodeId, s } = await document();
    const s2 = await openSession(t, actor, nodeId);
    const results = await Promise.all([office.lock(s, 'A'), office.lock(s2, 'B')]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
});

describe('saving', () => {
  it('creates one version per session, however many saves', async () => {
    const { t, actor, nodeId, s, original } = await document();
    await office.lock(s, 'L1');
    const contents = [docx(50), docx(60), docx(70)];
    for (const c of contents) {
      const result = await save(s, 'L1', c);
      const { blobId, at } = await office.info(s);
      expect(result).toEqual({ ok: true, blobId, at });
    }
    expect((await bytesOf(t, actor, nodeId)).equals(contents[2] ?? original)).toBe(true);
    const list = await versionsOf(t, actor, nodeId);
    expect(list).toHaveLength(1);
    expect((await bytesOf(t, actor, nodeId, list[0]?.versionId ?? '')).equals(original)).toBe(true);
    await office.unlock(s, 'L1');
    await expectClean(t);

    const second = await openSession(t, actor, nodeId);
    await cycle(second);
    expect(await versionsOf(t, actor, nodeId)).toHaveLength(2);
    expect(await hasVersion(t, actor, nodeId, contents[2] ?? original)).toBe(true);
  });

  it('lets two tabs save under the same lock, with one version', async () => {
    const { t, actor, nodeId, s } = await document();
    const s2 = await openSession(t, actor, nodeId);
    await office.lock(s, 'L1');
    for (const session of [s, s2, s]) {
      expect(await save(session, 'L1', docx())).toMatchObject({ ok: true });
    }
    expect(await versionsOf(t, actor, nodeId)).toHaveLength(1);
  });

  it('keeps the original content through 31 sessions of one token', async () => {
    const { t, actor, nodeId, s, original } = await document();
    for (let i = 0; i < 31; i++) await cycle(s);
    expect(await hasVersion(t, actor, nodeId, original)).toBe(true);
    expect(await versionsOf(t, actor, nodeId)).toHaveLength(1);
    await expectClean(t);
  });

  it('keeps the original content through 31 alternations of two tokens', async () => {
    const { t, actor, nodeId, s, original } = await document();
    const s2 = await openSession(t, actor, nodeId);
    let refused = 0;
    for (let i = 0; i < 31; i++) {
      await cycle(i % 2 === 0 ? s : s2).catch((error: unknown) => {
        expect(error).toBeInstanceOf(StaleSessionError);
        refused += 1;
      });
    }
    expect(refused).toBeGreaterThan(0);
    expect(await hasVersion(t, actor, nodeId, original)).toBe(true);
    await expectClean(t);
  });

  it('refuses to replace the work of another session without a trace', async () => {
    const { t, actor, nodeId, s } = await document();
    const s2 = await openSession(t, actor, nodeId);
    await cycle(s);
    const b = docx(99);
    await cycle(s2, b);
    await expect(cycle(s)).rejects.toBeInstanceOf(StaleSessionError);
    expect((await bytesOf(t, actor, nodeId)).equals(b)).toBe(true);
    await expectClean(t);
  });

  it('starts unarchived again after a lock is replaced, or expires and is taken back', async () => {
    const { t, actor, nodeId, s } = await document();
    const s2 = await openSession(t, actor, nodeId);
    await office.lock(s, 'L1');
    const a = docx();
    await save(s, 'L1', a);
    await office.lock(s2, 'L2', 'L1');
    const b = docx();
    expect(await save(s2, 'L2', b)).toMatchObject({ ok: true });
    expect(await hasVersion(t, actor, nodeId, a)).toBe(true);
    await expireLock(nodeId);
    const s3 = await openSession(t, actor, nodeId);
    await office.lock(s3, 'L2');
    expect(await save(s3, 'L2', docx())).toMatchObject({ ok: true });
    expect(await hasVersion(t, actor, nodeId, b)).toBe(true);
  });

  it('refuses wrong sizes and contents, and leaves nothing behind', async () => {
    const { t, actor, nodeId, s, original } = await document();
    await office.lock(s, 'L1');
    const good = docx();
    const tries: [Promise<unknown>, new () => Error][] = [
      [save(s, 'L1', good, office, good.length + 1), UploadSizeMismatchError],
      [save(s, 'L1', good, office, good.length - 1), UploadSizeMismatchError],
      [save(s, 'L1', good, office, 0), NotEditableError],
      [save(s, 'L1', good, office, -1), NotEditableError],
      [save(s, 'L1', good, office, Number.NaN), NotEditableError],
      [save(s, 'L1', Buffer.alloc(0)), NotEditableError],
      [save(s, 'L1', Buffer.alloc(0), office, 40), NotEditableError],
      [save(s, 'L1', good, office, MAX_EDITABLE_BYTES + 1), NotEditableError],
      [save(s, 'L1', Buffer.from('PK\u0003')), NotEditableError],
      [save(s, 'L1', Buffer.from('{\\rtf1 texte}')), NotEditableError],
    ];
    const results = await Promise.allSettled(tries.map(([p]) => p));
    results.forEach((r, i) => {
      expect(r.status === 'rejected' && r.reason, String(i)).toBeInstanceOf(tries[i]?.[1]);
    });
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    expect(await versionsOf(t, actor, nodeId)).toEqual([]);
    await expectClean(t);
  });

  it('reads the ZIP signature across chunks of any size', async () => {
    const { t, actor, nodeId, s } = await document();
    await office.lock(s, 'L1');
    const bytes = docx();
    await office.save(s, 'L1', streamOf(bytes, 1), bytes.length);
    expect((await bytesOf(t, actor, nodeId)).equals(bytes)).toBe(true);
  });

  it('takes injected formats, with or without the ZIP signature', async () => {
    const { t, actor, root } = await f.tenant();
    const { nodeId } = await uploadClean(f, t, actor, root, 'a.wopitest', Buffer.from('brut'));
    const lax = f.makeOffice({ formats: new Map([['wopitest', { zip: false }]]) });
    await expect(office.open(t, actor, nodeId)).rejects.toBeInstanceOf(NotEditableError);
    const { accessToken } = await lax.open(t, actor, nodeId);
    const s = await lax.resolve(accessToken, nodeId);
    if (s === null) throw new Error('session attendue');
    await lax.lock(s, 'L');
    await expect(save(s, 'L', Buffer.alloc(0), lax, -1)).rejects.toBeInstanceOf(NotEditableError);
    // Sans exigence ZIP, un contenu vide est admis : le validateur WOPI de Microsoft en enregistre un.
    expect(await save(s, 'L', Buffer.alloc(0), lax)).toMatchObject({ ok: true });
    expect((await f.drive.getNode(t, actor, nodeId)).sizeBytes).toBe(0);
    expect(await save(s, 'L', Buffer.from('autre'), lax)).toMatchObject({ ok: true });
    await expectClean(t);
  });

  it('saves an open document up to twice the daily volume, and nothing else past it (D-121)', async () => {
    const { t, actor, root } = await f.tenant({ uploadGbPerDay: 1000 / 2 ** 30 });
    const file = await uploadClean(f, t, actor, root, 'a.docx', docx(400));
    const s = await openSession(t, actor, file.nodeId);
    await office.lock(s, 'L');
    for (let i = 0; i < 2; i += 1) {
      expect(await save(s, 'L', docx(400))).toMatchObject({ ok: true });
    }
    // 1 200 octets sur 1 000 : plus aucun envoi, mais le document ouvert s'enregistre encore.
    await expect(uploadClean(f, t, actor, root, 'b.docx', docx(400))).rejects.toBeInstanceOf(
      DailyVolumeError,
    );
    await expect(save(s, 'L', docx(801))).rejects.toBeInstanceOf(DailyVolumeError);
    expect(await save(s, 'L', docx(800))).toMatchObject({ ok: true });
    await expect(save(s, 'L', docx(200))).rejects.toBeInstanceOf(DailyVolumeError);
    await expectClean(t);
  });

  it('refuses beyond the quota or the file size limit, and keeps the content', async () => {
    const { t, actor, nodeId, s, original } = await document(1);
    await office.lock(s, 'L1');
    await rows(
      `update drive.usage set reserved_bytes = $2::bigint - used_bytes - 30 where tenant_id = $1`,
      [t, 2 ** 30],
    );
    await expect(save(s, 'L1', docx(31))).rejects.toBeInstanceOf(QuotaExceededError);
    expect(await save(s, 'L1', docx(30))).toMatchObject({ ok: true });
    await rows(`update drive.usage set reserved_bytes = 0 where tenant_id = $1`, [t]);
    expect(await hasVersion(t, actor, nodeId, original)).toBe(true);

    const small = await f.tenant({ maxFileSizeMb: 1 });
    const file = await uploadClean(f, small.t, small.actor, small.root, 'a.docx', docx());
    const s2 = await openSession(small.t, small.actor, file.nodeId);
    await office.lock(s2, 'L');
    await expect(save(s2, 'L', docx(), office, 2 ** 20 + 1)).rejects.toBeInstanceOf(
      FileTooLargeError,
    );
    await expectClean(small.t);
  });

  it('requires the lock, except for an empty file', async () => {
    const { t, actor, nodeId, s } = await document();
    expect(await save(s, '', docx())).toEqual({ ok: false, currentLock: '' });
    expect(await save(s, 'L1', docx())).toEqual({ ok: false, currentLock: '' });
    await office.lock(s, 'L1');
    expect(await save(s, '', docx())).toEqual({ ok: false, currentLock: 'L1' });
    expect(await save(s, 'L2', docx())).toEqual({ ok: false, currentLock: 'L1' });
    await office.unlock(s, 'L1');
    await expectClean(t);
    // Fichier vide : deux enregistrements sans verrou en même temps, un seul passe.
    const empty = newId();
    await rows(
      `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256, origin) values ($1, $2, 0, sha256(''), 'editor')`,
      [t, empty],
    );
    await rows(`update drive.nodes set blob_id = $2, size_bytes = 0 where node_id = $1`, [
      nodeId,
      empty,
    ]);
    const results = await Promise.all([save(s, '', docx()), save(s, '', docx())]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, currentLock: '' }]);
    expect((await f.drive.getNode(t, actor, nodeId)).sizeBytes).toBe(40);
  });

  it('follows a rename and a move made while editing', async () => {
    const { t, actor, root, nodeId, s } = await document();
    const folder = await f.drive.createFolder(t, actor, root, 'Ailleurs');
    await office.lock(s, 'L1');
    await save(s, 'L1', docx());
    await f.drive.updateNode(t, actor, nodeId, { name: 'bilan.txt', parentId: folder.nodeId });
    const last = docx();
    expect(await save(s, 'L1', last)).toMatchObject({ ok: true });
    expect(await f.drive.getNode(t, actor, nodeId)).toMatchObject({
      name: 'bilan.txt',
      parentId: folder.nodeId,
    });
    expect((await bytesOf(t, actor, nodeId)).equals(last)).toBe(true);
    await expect(save(s, 'L1', Buffer.from('pas un zip'))).rejects.toBeInstanceOf(NotEditableError);
  });
});

describe('saving while something else happens', () => {
  it('refuses a slow save that ends after a newer one, under the same lock', async () => {
    const { t, actor, nodeId, s } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    const ready = held.next();
    const first = save(s, 'L1', docx(), slow);
    const release = await ready;
    const newer = docx();
    expect(await save(s, 'L1', newer)).toMatchObject({ ok: true });
    release();
    await expect(first).rejects.toBeInstanceOf(StaleSessionError);
    expect((await bytesOf(t, actor, nodeId)).equals(newer)).toBe(true);
    await expectClean(t);
  });

  it('accepts two overlapping saves that end in order', async () => {
    const { t, actor, nodeId, s } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    const ready1 = held.next();
    const first = save(s, 'L1', docx(), slow);
    const release1 = await ready1;
    const ready2 = held.next();
    const last = docx();
    const second = save(s, 'L1', last, slow);
    const release2 = await ready2;
    release1();
    expect(await first).toMatchObject({ ok: true });
    release2();
    expect(await second).toMatchObject({ ok: true });
    expect((await bytesOf(t, actor, nodeId)).equals(last)).toBe(true);
    expect(await versionsOf(t, actor, nodeId)).toHaveLength(1);
    await expectClean(t);
  });

  it('writes nothing for a request given up before its order number is taken', async () => {
    const { t, actor, root, nodeId, s, original } = await document();
    await office.lock(s, 'L1');
    const before = await lastSaveSeq();
    const bytes = docx();
    const body = () => streamOf(bytes);
    await expect(
      office.save(s, 'L1', body(), bytes.length, AbortSignal.abort()),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const tree = await blockTree(root);
    const controller = new AbortController();
    const pending = office.save(s, 'L1', body(), bytes.length, controller.signal);
    await tree.waiting(1);
    controller.abort();
    await tree.end();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });

    expect(await lastSaveSeq()).toBe(before);
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
  });

  it('goes to its end once its number is taken, even if the request is given up', async () => {
    const { t, actor, nodeId, s } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    const controller = new AbortController();
    const bytes = docx();
    const ready = held.next();
    const pending = slow.save(s, 'L1', streamOf(bytes), bytes.length, controller.signal);
    const release = await ready;
    controller.abort();
    release();
    expect(await pending).toMatchObject({ ok: true });
    expect((await bytesOf(t, actor, nodeId)).equals(bytes)).toBe(true);
  });

  it('never waits for the expired rows of another tree', async () => {
    const { t, actor, nodeId } = await document();
    const other: DriveActor = { userId: newId() };
    const otherRoot = (await f.drive.getRoot(t, other)).nodeId;
    const file = await uploadClean(f, t, other, otherRoot, 'b.docx', docx());
    const s = await openSession(t, other, file.nodeId);
    await office.lock(s, 'L');
    await expireLock(file.nodeId);
    await rows(`update drive.edit_tokens set expires_at = now() where node_id = $1`, [file.nodeId]);
    const blocked = await blocker(
      `select 1 from drive.edit_tokens t join drive.edit_locks l using (tenant_id, node_id)
        where node_id = $1 for update`,
      [file.nodeId],
    );
    const opened = office.open(t, actor, nodeId).then(() => 'opened');
    const result = await Promise.race([
      opened,
      blocked.waiting(1).then(
        () => 'blocked',
        () => 'never blocked',
      ),
    ]);
    await blocked.end();
    await opened;
    expect(result).toBe('opened');
  });

  it('survives saves, openings and emptied trashes together in several trees of a tenant', async () => {
    const { t, actor } = await f.tenant();
    const trees = [];
    for (const a of [actor, { userId: newId() }, { userId: newId() }]) {
      const root = (await f.drive.getRoot(t, a)).nodeId;
      const { nodeId } = await uploadClean(f, t, a, root, 'note.docx', docx());
      const s = await openSession(t, a, nodeId);
      await office.lock(s, 'L1');
      trees.push({ a, root, nodeId, s });
    }
    for (let round = 0; round < 2; round++) {
      for (const { a, root } of trees) {
        const bin = await f.drive.createFolder(t, a, root, `jeté ${String(round)}`);
        // Beaucoup de fichiers à effacer, chacun avec des jetons expirés que les ouvertures nettoient.
        await rows(
          `with b as (
             insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
             select $1, gen_random_uuid(), 0, sha256('') from generate_series(1, 1500) returning blob_id),
           n as (
             insert into drive.nodes (tenant_id, node_id, kind, owner_id, root_id, parent_id, name,
                                      name_key, blob_id)
             select $1, gen_random_uuid(), 'file', $2, $3, $4, blob_id::text, blob_id::text, blob_id
               from b returning node_id)
           select count(*) from n`,
          [t, a.userId, root, bin.nodeId],
        );
        await rows(
          `insert into drive.edit_tokens (tenant_id, token_hash, user_id, node_id, can_write, expires_at)
           select $1, sha256(gen_random_uuid()::text::bytea), $2, node_id, true, now() - random() * interval '1 hour'
             from drive.nodes, generate_series(1, 4) where parent_id = $3 order by random()`,
          [t, a.userId, bin.nodeId],
        );
        await f.drive.trash(t, a, bin.nodeId);
      }
      const results = await Promise.allSettled(
        trees.flatMap(({ a, nodeId, s }) => [
          f.drive.emptyTrash(t, a),
          save(s, 'L1', docx(40 + round)),
          // Des ouvertures à la suite : l'une d'elles nettoie pendant qu'une corbeille s'efface.
          (async () => {
            for (let i = 0; i < 6; i++) await office.open(t, a, nodeId);
          })(),
        ]),
      );
      expect(
        results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : [])),
      ).toEqual([]);
      await expectClean(t);
    }
  });

  it('keeps the usage exact through simultaneous saves of a file', async () => {
    const { t, actor, nodeId, s, original } = await document();
    const s2 = await openSession(t, actor, nodeId);
    await office.lock(s, 'L1');
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, i) => save(i % 2 === 0 ? s : s2, 'L1', docx(40 + i))),
    );
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(StaleSessionError);
      else expect(r.value).toMatchObject({ ok: true });
    }
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    expect(await versionsOf(t, actor, nodeId)).toHaveLength(1);
    expect(await hasVersion(t, actor, nodeId, original)).toBe(true);
    await expectClean(t);
  });

  it('refuses when the lock, the right or the file is gone after the transfer', async () => {
    const { t, actor, root, nodeId, s, original } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    const during = async (change: () => Promise<unknown>) => {
      await office.lock(s, 'L1');
      const ready = held.next();
      const pending = save(s, 'L1', docx(), slow);
      const release = await ready;
      await change();
      release();
      return pending;
    };
    expect(await during(() => office.unlock(s, 'L1'))).toEqual({ ok: false, currentLock: '' });
    expect(await during(() => office.lock(s, 'L2', 'L1'))).toEqual({
      ok: false,
      currentLock: 'L2',
    });
    await office.unlock(s, 'L2');
    const tuple = {
      object: { type: 'drive_node', id: root },
      relation: 'owner' as const,
      subject: { type: 'user', id: actor.userId },
    };
    await expect(during(() => f.authz.deleteRelations(t, [tuple]))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await f.authz.writeRelations(t, [tuple]);
    await expect(
      during(() => {
        f.disabled.add(actor.userId);
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    f.disabled.delete(actor.userId);
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
    // Fichier mis à la corbeille puis effacé, verrou expiré, pendant le transfert.
    await expect(
      during(async () => {
        await expireLock(nodeId);
        await f.drive.trash(t, actor, nodeId);
        await f.drive.emptyTrash(t, actor);
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expectClean(t);
  });

  it('gives the reservation back when core stops during the transfer, and then writes nothing', async () => {
    const { t, actor, root, nodeId, s, original } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    const ready = held.next();
    const pending = save(s, 'L1', docx(), slow);
    const release = await ready;
    const [row] = await rows<{ upload_id: string; blob_id: string; minutes: number }>(
      `select upload_id, blob_id, extract(epoch from expires_at - now())::int / 60 as minutes
         from drive.uploads where tenant_id = $1`,
      [t],
    );
    // Deux heures : un enregistrement en cours a largement le temps de finir avant le nettoyage.
    expect(row?.minutes).toBeGreaterThan(115);
    expect(row?.minutes).toBeLessThanOrEqual(120);
    const { uploadId } = await f.drive.startUpload(t, actor, {
      parentId: root,
      name: 'envoi.bin',
      sizeBytes: 1,
    });
    await f.drive.cancelUpload(t, actor, uploadId);
    expect((await f.drive.getUsage(t)).reservedBytes).toBe(40);

    await rows(`update drive.uploads set expires_at = now() - interval '1 second'`);
    const next = await f.drive.startUpload(t, actor, {
      parentId: root,
      name: 'envoi.bin',
      sizeBytes: 1,
    });
    await f.drive.cancelUpload(t, actor, next.uploadId);
    expect((await f.drive.getUsage(t)).reservedBytes).toBe(0);
    const events = await rows<{ payload: { blobIds: string[] } }>(
      `select payload from drive.outbox where tenant_id = $1 and type = $2`,
      [t, BLOBS_DISCARDED],
    );
    expect(events.map((e) => e.payload)).toEqual([{ blobIds: [row?.blob_id] }]);
    const [handle] = createDriveHandlers({ storage: f.storage })[BLOBS_DISCARDED] ?? [];
    await handle?.({
      id: newId(),
      tenantId: t,
      type: BLOBS_DISCARDED,
      payload: events[0]?.payload,
      createdAt: new Date().toISOString(),
      attempts: 1,
    });
    const objects = await f.client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }),
    );
    expect(objects.KeyCount).toBe(1);

    // Le processus n'était que lent : il ne peut plus rien écrire.
    release();
    await expect(pending).rejects.toBeInstanceOf(StaleSessionError);
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
  });

  it('keeps its reservation out of reach of the upload routes, and out of their limit', async () => {
    const { t, actor, root, s } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    // L'utilisateur a déjà tous ses téléversements ouverts.
    const fill = (n: number) =>
      rows(
        `insert into drive.uploads (tenant_id, upload_id, user_id, parent_id, name, name_key,
                                    size_bytes, blob_id, expires_at)
         select $1, gen_random_uuid(), $2, $3, 'n', 'n', 0, gen_random_uuid(), now() + interval '1 hour'
           from generate_series(1, $4::int)`,
        [t, actor.userId, root, n],
      );
    await fill(MAX_OPEN_UPLOADS - 1);
    const ready = held.next();
    const pending = save(s, 'L1', docx(), slow);
    const release = await ready;
    const [row] = await rows<{ id: string }>(
      `select upload_id::text as id from drive.uploads where tenant_id = $1 and edit`,
      [t],
    );
    const id = row?.id ?? '';
    await expect(f.drive.cancelUpload(t, actor, id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.drive.receiveUpload(t, actor, id, streamOf(docx()))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    // Le centième téléversement passe : l'enregistrement n'en occupe pas la place.
    await f.drive.startUpload(t, actor, { parentId: root, name: 'z.bin', sizeBytes: 0 });
    release();
    expect(await pending).toMatchObject({ ok: true });
    expect(await save(s, 'L1', docx())).toMatchObject({ ok: true });
  });
});

describe('open files', () => {
  it('go to the trash only once their lock is gone, themselves or with a folder above', async () => {
    const { t, actor, root } = await f.tenant();
    const top = await f.drive.createFolder(t, actor, root, 'Haut');
    const inner = await f.drive.createFolder(t, actor, top.nodeId, 'Bas');
    const beside = await f.drive.createFolder(t, actor, root, 'À côté');
    const { nodeId } = await uploadClean(f, t, actor, inner.nodeId, 'a.docx', docx());
    const s = await openSession(t, actor, nodeId);
    await office.lock(s, 'L1');
    for (const id of [nodeId, inner.nodeId, top.nodeId]) {
      await expect(f.drive.trash(t, actor, id)).rejects.toBeInstanceOf(FileInUseError);
    }
    await f.drive.trash(t, actor, beside.nodeId);
    await expireLock(nodeId);
    await f.drive.trash(t, actor, top.nodeId);
    await expect(office.lock(s, 'L2')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('are either locked or trashed, never both', async () => {
    const { t, actor, root } = await f.tenant();
    for (let i = 0; i < 10; i++) {
      const { nodeId } = await uploadClean(f, t, actor, root, `${String(i)}.docx`, docx());
      const s = await openSession(t, actor, nodeId);
      const [lock, trash] = await Promise.allSettled([
        office.lock(s, 'L'),
        f.drive.trash(t, actor, nodeId),
      ]);
      if (lock.status === 'fulfilled') {
        expect(trash.status === 'rejected' && trash.reason).toBeInstanceOf(FileInUseError);
      } else {
        expect(lock.reason).toBeInstanceOf(NotFoundError);
        expect(trash.status).toBe('fulfilled');
      }
    }
  });

  it('refuse a restoration, which then cuts the tokens of the file only', async () => {
    const { t, actor, root, nodeId, s, original } = await document();
    const other = await uploadClean(f, t, actor, root, 'autre.docx', docx());
    const { accessToken: otherToken } = await office.open(t, actor, other.nodeId);
    const { accessToken } = await office.open(t, actor, nodeId);
    await office.lock(s, 'L1');
    await save(s, 'L1', docx());
    const versionId = (await versionsOf(t, actor, nodeId))[0]?.versionId ?? '';
    await expect(f.drive.restoreVersion(t, actor, nodeId, versionId)).rejects.toBeInstanceOf(
      FileInUseError,
    );
    await office.unlock(s, 'L1');
    await f.drive.restoreVersion(t, actor, nodeId, versionId);
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    expect(await office.resolve(accessToken, nodeId)).toBeNull();
    expect(await office.resolve(otherToken, other.nodeId)).not.toBeNull();
    // Une demande déjà admise ne repose pas de verrou.
    await expect(office.lock(s, 'L2')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuse a late save after the lock expired and a version was restored', async () => {
    const { t, actor, nodeId, s, original } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    await save(s, 'L1', docx());
    const late = async (then: () => Promise<unknown>) => {
      const ready = held.next();
      const pending = save(s, 'L1', docx(), slow);
      const release = await ready;
      await expireLock(nodeId);
      const list = await versionsOf(t, actor, nodeId);
      await f.drive.restoreVersion(t, actor, nodeId, list.at(-1)?.versionId ?? '');
      await then();
      release();
      return pending;
    };
    expect(await late(() => Promise.resolve())).toEqual({ ok: false, currentLock: '' });
    expect(await save(s, 'L1', docx())).toEqual({ ok: false, currentLock: '' });
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
  });

  it('refuse a save started before a restoration, even with a valid lock and token', async () => {
    const { t, actor, nodeId, s, original } = await document();
    await cycle(s);
    const s2 = await openSession(t, actor, nodeId);
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s2, 'L1');
    const ready = held.next();
    const pending = save(s2, 'L1', docx(), slow);
    const release = await ready;
    const [token] = await rows<{ token_hash: Buffer }>(
      `select token_hash from drive.edit_tokens where encode(token_hash, 'hex') = $1`,
      [s2.tokenHash],
    );
    await expireLock(nodeId);
    const versionId = (await versionsOf(t, actor, nodeId))[0]?.versionId ?? '';
    await f.drive.restoreVersion(t, actor, nodeId, versionId);
    // Jeton et verrou rétablis de force : le numéro d'ordre suffit à refuser.
    await rows(
      `insert into drive.edit_tokens (tenant_id, token_hash, user_id, node_id, can_write, expires_at)
       values ($1, $2, $3, $4, true, now() + interval '1 hour')`,
      [t, token?.token_hash, actor.userId, nodeId],
    );
    await office.lock(s2, 'L1');
    release();
    await expect(pending).rejects.toBeInstanceOf(StaleSessionError);
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
  });
});

describe('revoking everything', () => {
  it('leaves no token and no lock, in one tenant or in all', async () => {
    const [a, b, c] = [await document(), await document(), await document()];
    for (const d of [a, b, c]) await office.lock(d.s, 'L');
    const revocation = createOfficeRevocation({
      db: f.mdb.open('drive'),
      listTenants: () => Promise.resolve([a.t, b.t, c.t]),
    });
    const left = async () =>
      (
        await rows<{ t: string }>(
          `select distinct tenant_id::text as t from (
             select tenant_id from drive.edit_tokens union all select tenant_id from drive.edit_locks) r
            where tenant_id = any($1) order by 1`,
          [[a.t, b.t, c.t]],
        )
      ).map((r) => r.t);
    expect(await revocation.revokeAll(a.t)).toEqual({ tokens: 1, locks: 1 });
    expect(await left()).toEqual([b.t, c.t].sort());
    await expect(office.lock(a.s, 'L')).rejects.toBeInstanceOf(NotFoundError);
    expect(await revocation.revokeAll()).toEqual({ tokens: 2, locks: 2 });
    expect(await left()).toEqual([]);
  });

  it('goes on after a tenant that fails, and tells which ones are left', async () => {
    const [a, b, c] = [await document(), await document(), await document()];
    for (const d of [a, b, c]) await office.lock(d.s, 'L');
    const db = f.mdb.open('drive');
    const revocation = createOfficeRevocation({
      db: {
        ...db,
        withTenant: (t, fn) =>
          t === b.t ? Promise.reject(new Error('base coupée')) : db.withTenant(t, fn),
      },
      listTenants: () => Promise.resolve([a.t, b.t, c.t]),
    });
    const error: unknown = await revocation.revokeAll().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RevocationIncompleteError);
    expect(error).toMatchObject({
      remaining: [b.t],
      revoked: { tokens: 2, locks: 2 },
      cause: { message: 'base coupée' },
    });
    expect(await office.getLock(b.s)).toBe('L');
    expect(await office.getLock(c.s)).toBe('');
  });

  it('refuses a save whose token was revoked during the transfer', async () => {
    const { t, actor, nodeId, s, original } = await document();
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    const revocation = createOfficeRevocation({
      db: f.mdb.open('drive'),
      listTenants: () => Promise.resolve([t]),
    });
    await office.lock(s, 'L1');
    const ready = held.next();
    const pending = save(s, 'L1', docx(), slow);
    const release = await ready;
    await revocation.revokeAll(t);
    release();
    expect(await pending).toEqual({ ok: false, currentLock: '' });
    expect((await bytesOf(t, actor, nodeId)).equals(original)).toBe(true);
    await expectClean(t);
  });

  it('waits for a save and an opening already writing, and leaves nothing of them', async () => {
    const { t, actor, nodeId, s } = await document();
    const revocation = createOfficeRevocation({
      db: f.mdb.open('drive'),
      listTenants: () => Promise.resolve([t]),
    });
    const left = () =>
      rows(
        `select node_id from drive.edit_tokens where tenant_id = $1
         union all select node_id from drive.edit_locks where tenant_id = $1`,
        [t],
      );
    const held = heldStorage();
    const slow = f.makeOffice({ storage: held.storage });
    await office.lock(s, 'L1');
    const ready = held.next();
    const bytes = docx();
    const saving = save(s, 'L1', bytes, slow);
    const release = await ready;
    // La transaction finale prend le jeton, puis attend le quota.
    const usage = await blocker(`select 1 from drive.usage where tenant_id = $1 for update`, [t]);
    release();
    await usage.waiting(1);
    const revoking = revocation.revokeAll(t);
    await usage.waiting(2);
    await usage.end();
    expect(await saving).toMatchObject({ ok: true });
    expect(await revoking).toEqual({ tokens: 1, locks: 1 });
    expect(await left()).toEqual([]);
    expect((await bytesOf(t, actor, nodeId)).equals(bytes)).toBe(true);

    // L'ouverture a inséré son jeton, puis attend la ligne du fichier (clé étrangère).
    const node = await blocker(`select 1 from drive.nodes where node_id = $1 for update`, [nodeId]);
    const opening = office.open(t, actor, nodeId);
    await node.waiting(1);
    const again = revocation.revokeAll(t);
    await node.waiting(2);
    await node.end();
    await opening;
    expect(await again).toEqual({ tokens: 1, locks: 0 });
    expect(await left()).toEqual([]);
  });
});

describe('creating a blank document', () => {
  /** Aucun objet S3 dans l'espace du tenant. */
  async function expectNoObject(t: TenantId): Promise<void> {
    const { Contents = [] } = await f.client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }),
    );
    expect(Contents).toEqual([]);
  }

  const KINDS = [
    ['document', 'docx', 'wordprocessingml.document.main+xml', 'word/document.xml'],
    ['spreadsheet', 'xlsx', 'spreadsheetml.sheet.main+xml', 'xl/workbook.xml'],
    ['presentation', 'pptx', 'presentationml.presentation.main+xml', 'ppt/presentation.xml'],
  ] as const;

  it.each(KINDS)(
    'makes a readable %s that opens in the editor, counted in the quota',
    async (kind, ext, mainType, mainPart) => {
      const { t, actor, root } = await f.tenant();
      const node = await office.create(t, actor, root, { kind, name: 'Rapport' });
      expect(node).toMatchObject({ kind: 'file', parentId: root, name: `Rapport.${ext}` });
      const bytes = await bytesOf(t, actor, node.nodeId);
      expect(node.sizeBytes).toBe(bytes.length);
      expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
      const parts = readZip(bytes);
      const types = parts.find((p) => p.name === '[Content_Types].xml')?.data.toString() ?? '';
      expect(types).toContain(
        `PartName="/${mainPart}" ContentType="application/vnd.openxmlformats-officedocument.${mainType}"`,
      );
      const [usage] = await rows<{ used: string }>(
        `select used_bytes::text as used from drive.usage where tenant_id = $1`,
        [t],
      );
      expect(usage?.used).toBe(String(bytes.length));
      // Le fichier créé est un fichier comme un autre : il s'ouvre dans l'éditeur, sans version.
      const { action } = await office.open(t, actor, node.nodeId);
      expect(decodeURIComponent(action)).toContain(`/wopi/files/${node.nodeId}`);
      expect(await versionsOf(t, actor, node.nodeId)).toEqual([]);
      await expectClean(t);
    },
  );

  it('adds the extension only when it is missing, whatever its case', async () => {
    const { t, actor, root } = await f.tenant();
    const names = async (kind: 'document' | 'spreadsheet', name: string) =>
      (await office.create(t, actor, root, { kind, name })).name;
    expect(await names('document', 'Rapport.docx')).toBe('Rapport.docx');
    expect(await names('document', 'Bilan.DOCX')).toBe('Bilan.DOCX');
    expect(await names('document', 'Notes.Docx')).toBe('Notes.Docx');
    expect(await names('document', 'Budget.xlsx')).toBe('Budget.xlsx.docx');
    expect(await names('document', 'Plan.doc')).toBe('Plan.doc.docx');
    expect(await names('document', 'v1.2')).toBe('v1.2.docx');
    expect(await names('spreadsheet', 'Budget.xlsx')).toBe('Budget.xlsx');
    // Une extension sans nom devant elle n'en est pas une : le fichier serait refusé par l'éditeur.
    expect(await names('document', '.docx')).toBe('.docx.docx');
  });

  it('counts the length of the completed name, and applies the rules of names', async () => {
    const { t, actor, root } = await f.tenant();
    const create = (name: string) => office.create(t, actor, root, { kind: 'document', name });
    expect((await create('a'.repeat(250))).name).toHaveLength(255);
    await expect(create('a'.repeat(251))).rejects.toThrow(InvalidNameError);
    expect((await create(`${'b'.repeat(245)}.docx`)).name).toHaveLength(250);
    for (const bad of ['', 'a/b', 'fin.', 'CON', 'a\u0000b']) {
      await expect(create(bad)).rejects.toThrow(InvalidNameError);
    }
    await expectClean(t);
  });

  it('refuses a name that is taken, whatever its case, and leaves nothing', async () => {
    const { t, actor, root } = await f.tenant();
    await office.create(t, actor, root, { kind: 'document', name: 'Rapport' });
    const before = await rows<{ n: number }>(`select count(*)::int as n from drive.blobs`);
    for (const name of ['rapport', 'RAPPORT.DOCX', 'Rapport.docx']) {
      await expect(
        office.create(t, actor, root, { kind: 'document', name }),
      ).rejects.toBeInstanceOf(NameTakenError);
    }
    // Un dossier de ce nom l'occupe aussi.
    await f.drive.createFolder(t, actor, root, 'Dossier.docx');
    await expect(
      office.create(t, actor, root, { kind: 'document', name: 'dossier' }),
    ).rejects.toBeInstanceOf(NameTakenError);
    expect(await rows(`select count(*)::int as n from drive.blobs`)).toEqual(before);
    await expectClean(t);
  });

  it('makes one document when two are asked for at the same time', async () => {
    const { t, actor, root } = await f.tenant();
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => office.create(t, actor, root, { kind: 'spreadsheet', name: 'Budget' })),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(NameTakenError);
    }
    expect(await f.drive.listChildren(t, actor, root, { limit: 10 })).toMatchObject({
      items: [{ name: 'Budget.xlsx' }],
    });
    await expectClean(t);
  });

  it('answers 404 for a folder of another tenant, of another member, a file or a trashed folder', async () => {
    const alice = await f.tenant();
    const bob = await f.tenant();
    const folder = await f.drive.createFolder(alice.t, alice.actor, alice.root, 'Privé');
    const file = await uploadClean(f, alice.t, alice.actor, alice.root, 'a.docx', docx());
    const trashed = await f.drive.createFolder(alice.t, alice.actor, alice.root, 'Corbeille');
    await f.drive.trash(alice.t, alice.actor, trashed.nodeId);
    const carol = { userId: newId() };
    const attempts = [
      [bob.t, bob.actor, folder.nodeId],
      [alice.t, carol, folder.nodeId],
      [alice.t, carol, alice.root],
      [alice.t, alice.actor, file.nodeId],
      [alice.t, alice.actor, trashed.nodeId],
      [alice.t, alice.actor, newId()],
      [alice.t, alice.actor, 'pas-un-identifiant'],
    ] as const;
    for (const [t, actor, parent] of attempts) {
      await expect(
        office.create(t, actor, parent, { kind: 'document', name: 'Intrus' }),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
    expect(await rows(`select 1 from drive.nodes where name_key like 'intrus%'`)).toEqual([]);
    await expectClean(alice.t);
    await expectNoObject(bob.t);
  });

  it('refuses beyond the quota and writes nothing to S3', async () => {
    const { t, actor, root } = await f.tenant({ storageGb: 1 });
    await uploadClean(f, t, actor, root, 'a.docx', docx());
    await rows(
      `update drive.usage set reserved_bytes = $2::bigint - used_bytes - 100 where tenant_id = $1`,
      [t, 2 ** 30],
    );
    await expect(
      office.create(t, actor, root, { kind: 'presentation', name: 'Cours' }),
    ).rejects.toBeInstanceOf(QuotaExceededError);
    await rows(`update drive.usage set reserved_bytes = 0 where tenant_id = $1`, [t]);
    expect(await f.drive.listChildren(t, actor, root, { limit: 10 })).toMatchObject({
      items: [{ name: 'a.docx' }],
    });
    await expectClean(t);
    // Seul le fichier envoyé d'abord est dans S3 : le document refusé n'y a rien laissé.
    const { Contents = [] } = await f.client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: `t/${t}/` }),
    );
    expect(Contents).toHaveLength(1);
  });

  it('gives the space back and keeps no object when S3 fails', async () => {
    const { t, actor, root } = await f.tenant();
    const broken = f.makeOffice({
      storage: { ...f.storage, put: () => Promise.reject(new Error('S3 injoignable')) },
    });
    await expect(
      broken.create(t, actor, root, { kind: 'document', name: 'Perdu' }),
    ).rejects.toThrow('S3 injoignable');
    expect(await f.drive.listChildren(t, actor, root, { limit: 10 })).toMatchObject({ items: [] });
    await expectClean(t);
    await expect(
      office.create(t, actor, root, { kind: 'document', name: 'Perdu' }),
    ).resolves.toBeDefined();
  });

  it('refuses a kind that does not exist', async () => {
    const { t, actor, root } = await f.tenant();
    await expect(
      office.create(t, actor, root, { kind: 'drawing' as 'document', name: 'x' }),
    ).rejects.toThrow();
    await expectNoObject(t);
  });
});
