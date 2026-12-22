// Règles d'accès par statut d'analyse, appliquées à chaque chemin qui sert un contenu (D-90, tâche 8).
import { randomBytes } from 'node:crypto';
import { newId, type TenantId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type DriveActor,
  NotFoundError,
  NotReleasableError,
  type OfficeApi,
  type OfficeSession,
  ScanBlockedError,
} from '../src/index.ts';
import { markReleased, releaseStateOf } from '../src/infra/scans.ts';
import {
  blobIdOf,
  type DriveFixture,
  readAll,
  setVerdict,
  startDriveFixture,
  uploadFile,
  type Verdict,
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

const q = async <T extends object>(query: string, params: unknown[] = []): Promise<T[]> =>
  (await f.mdb.env.superuser.query(query, params)).rows as T[];

const ticketOf = (url: string) => url.replace('/api/v1/drive/downloads/', '');

/** Un fichier téléversé par Alice, avec le verdict donné. */
async function fileWith(verdict: Verdict, name = 'a.bin') {
  const { t, actor, root } = await f.tenant();
  const node = await uploadFile(f.drive, t, actor, root, name, randomBytes(30));
  const blobId = await blobIdOf(f, t, node.nodeId);
  await setVerdict(f, t, blobId, verdict);
  return { t, actor, root, nodeId: node.nodeId, blobId };
}

/** Le refus attendu d'un module, jamais une autre erreur. */
async function refusal(p: Promise<unknown>) {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ScanBlockedError);
  const { refusal: kind, reason } = error as ScanBlockedError;
  return { refusal: kind, reason };
}

const INFECTED: Verdict = { status: 'infected', signature: 'Test.Signature' };
const ENCRYPTED: Verdict = { status: 'unscannable', reason: 'encrypted' };

describe('ticket de téléchargement, par statut', () => {
  it('rend un ticket pour un contenu clean, pending (déposant) ou unscannable/too_large (déposant)', async () => {
    for (const verdict of [
      { status: 'clean' },
      { status: 'pending' },
      { status: 'unscannable', reason: 'too_large' },
    ] as const) {
      const { t, actor, nodeId } = await fileWith(verdict);
      const { url } = await f.drive.issueDownload(t, actor, nodeId);
      expect((await f.drive.openDownload(ticketOf(url), {}))?.status).toBe(200);
    }
  });

  it('refuse un infected (file-infected) et un unscannable non libéré (file-unscannable, avec la raison)', async () => {
    const infected = await fileWith(INFECTED);
    expect(
      await refusal(f.drive.issueDownload(infected.t, infected.actor, infected.nodeId)),
    ).toEqual({ refusal: 'file-infected', reason: null });
    for (const reason of ['encrypted', 'bomb', 'limits'] as const) {
      const file = await fileWith({ status: 'unscannable', reason });
      expect(await refusal(f.drive.issueDownload(file.t, file.actor, file.nodeId))).toEqual({
        refusal: 'file-unscannable',
        reason,
      });
    }
  });

  it('un contenu libéré par son déposant se télécharge', async () => {
    const { t, actor, nodeId } = await fileWith(ENCRYPTED);
    const { node } = await f.drive.release(t, actor, nodeId);
    expect(node.scan).toMatchObject({ status: 'unscannable', reason: 'encrypted', released: true });
    const { url } = await f.drive.issueDownload(t, actor, nodeId);
    expect((await f.drive.openDownload(ticketOf(url), {}))?.status).toBe(200);
  });

  it('un rescan qui trouve une menace après l’émission : le retrait suivant répond null (404)', async () => {
    const { t, actor, nodeId, blobId } = await fileWith({ status: 'clean' });
    const { url } = await f.drive.issueDownload(t, actor, nodeId);
    await setVerdict(f, t, blobId, INFECTED);
    expect(await f.drive.openDownload(ticketOf(url), {})).toBeNull();
    // Une plage ou une relecture n'y change rien.
    expect(await f.drive.openDownload(ticketOf(url), { range: 'bytes=0-3' })).toBeNull();
  });

  it('un rescan garde le statut : un infected reste refusé pendant la nouvelle analyse', async () => {
    const { t, actor, nodeId, blobId } = await fileWith(INFECTED);
    await q(
      'update drive.blobs set scan_seq = scan_seq + 1, scan_queued_at = now() where blob_id = $1',
      [blobId],
    );
    await refusal(f.drive.issueDownload(t, actor, nodeId));
  });
});

describe('repli du déposant (contenu d’avant la 1.3) et déposant ≠ propriétaire (C2)', () => {
  it('created_by nul : le propriétaire du fichier est le déposant, les autres membres sont refusés', async () => {
    const { t, actor, root, nodeId, blobId } = await fileWith({
      status: 'unscannable',
      reason: 'too_large',
    });
    await q('update drive.blobs set created_by = null where blob_id = $1', [blobId]);
    const { url } = await f.drive.issueDownload(t, actor, nodeId);
    expect((await f.drive.openDownload(ticketOf(url), {}))?.status).toBe(200);

    const dora: DriveActor = { userId: newId() };
    await f.authz.writeRelations(t, [
      {
        object: { type: 'drive_node', id: root },
        relation: 'editor',
        subject: { type: 'user', id: dora.userId },
      },
    ]);
    expect(await refusal(f.drive.issueDownload(t, dora, nodeId))).toEqual({
      refusal: 'file-unscannable',
      reason: 'too_large',
    });
  });

  it('C2 : un contenu déposé par Carol dans le dossier d’Alice suit Carol, pas la propriétaire du dossier', async () => {
    const { t, actor: alice, root } = await f.tenant();
    const carol: DriveActor = { userId: newId() };
    await f.authz.writeRelations(t, [
      {
        object: { type: 'drive_node', id: root },
        relation: 'editor',
        subject: { type: 'user', id: carol.userId },
      },
    ]);
    const node = await uploadFile(f.drive, t, carol, root, 'carol.zip', randomBytes(30));
    const blobId = await blobIdOf(f, t, node.nodeId);
    const [row] = await q<{ created_by: string }>(
      'select created_by::text from drive.blobs where blob_id = $1',
      [blobId],
    );
    expect(row?.created_by).toBe(carol.userId);

    // Pending : téléchargement par la déposante seulement.
    await f.drive.issueDownload(t, carol, node.nodeId);
    expect(await refusal(f.drive.issueDownload(t, alice, node.nodeId))).toMatchObject({
      refusal: 'scan-pending',
    });

    // Archive chiffrée : la libération et le téléchargement suivent Carol.
    await setVerdict(f, t, blobId, ENCRYPTED);
    await expect(f.drive.release(t, alice, node.nodeId)).rejects.toBeInstanceOf(NotFoundError);
    await f.drive.release(t, carol, node.nodeId);
    await f.drive.issueDownload(t, carol, node.nodeId);
    expect(await refusal(f.drive.issueDownload(t, alice, node.nodeId))).toMatchObject({
      refusal: 'file-unscannable',
    });
  });
});

describe('versions', () => {
  /** Un fichier dont une version porte ce verdict (la version cite le contenu d'un autre fichier). */
  async function withVersion(verdict: Verdict) {
    const { t, actor, root, nodeId } = await fileWith({ status: 'clean' });
    const old = await uploadFile(f.drive, t, actor, root, 'ancien.bin', randomBytes(11));
    const blobId = await blobIdOf(f, t, old.nodeId);
    await setVerdict(f, t, blobId, verdict);
    const versionId = newId();
    await q(
      `insert into drive.versions (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       values ($1, $2, $3, $4, 11, $5, now() - interval '1 hour')`,
      [t, versionId, nodeId, blobId, actor.userId],
    );
    return { t, actor, nodeId, versionId, blobId };
  }

  it('une version infected : téléchargement et restauration refusés', async () => {
    const v = await withVersion(INFECTED);
    await refusal(f.drive.issueDownload(v.t, v.actor, v.nodeId, v.versionId));
    await refusal(f.drive.restoreVersion(v.t, v.actor, v.nodeId, v.versionId));
    expect((await f.drive.getNode(v.t, v.actor, v.nodeId)).sizeBytes).toBe(30);
  });

  it('un ticket de version suit le contenu de la version, pas celui du fichier (point 9)', async () => {
    // (a) version saine, contenu courant infecté : le ticket de la version sert.
    const a = await withVersion({ status: 'clean' });
    await setVerdict(f, a.t, await blobIdOf(f, a.t, a.nodeId), INFECTED);
    await refusal(f.drive.issueDownload(a.t, a.actor, a.nodeId));
    const { url } = await f.drive.issueDownload(a.t, a.actor, a.nodeId, a.versionId);
    expect((await f.drive.openDownload(ticketOf(url), {}))?.status).toBe(200);
    // (b) version saine, devenue infectée après l'émission : le retrait répond null (404).
    const b = await withVersion({ status: 'clean' });
    const issued = await f.drive.issueDownload(b.t, b.actor, b.nodeId, b.versionId);
    await setVerdict(f, b.t, b.blobId, INFECTED);
    expect(await f.drive.openDownload(ticketOf(issued.url), {})).toBeNull();
  });

  it('restaurer exige l’usage download sur la version : un non-déposant refusé, une version unscannable libérée d’abord', async () => {
    const v = await withVersion({ status: 'pending' });
    const root = (await f.drive.getRoot(v.t, v.actor)).nodeId;
    const dora: DriveActor = { userId: newId() };
    await f.authz.writeRelations(v.t, [
      {
        object: { type: 'drive_node', id: root },
        relation: 'editor',
        subject: { type: 'user', id: dora.userId },
      },
    ]);
    expect(await refusal(f.drive.restoreVersion(v.t, dora, v.nodeId, v.versionId))).toMatchObject({
      refusal: 'scan-pending',
    });
    await setVerdict(f, v.t, v.blobId, ENCRYPTED);
    await refusal(f.drive.restoreVersion(v.t, v.actor, v.nodeId, v.versionId));
    await f.drive.release(v.t, v.actor, v.nodeId, v.versionId);
    expect((await f.drive.restoreVersion(v.t, v.actor, v.nodeId, v.versionId)).sizeBytes).toBe(11);
  });

  it('une version clean restaurée rend le fichier utilisable, avec son statut', async () => {
    const v = await withVersion({ status: 'clean' });
    const restored = await f.drive.restoreVersion(v.t, v.actor, v.nodeId, v.versionId);
    expect(restored).toMatchObject({ sizeBytes: 11, scan: { status: 'clean', released: false } });
    const { url } = await f.drive.issueDownload(v.t, v.actor, v.nodeId);
    expect(
      (await readAll((await f.drive.openDownload(ticketOf(url), {}))?.body ?? null)).length,
    ).toBe(11);
  });

  it('la liste des versions et celle des enfants portent le statut de chaque contenu', async () => {
    const v = await withVersion(ENCRYPTED);
    const list = await f.drive.listVersions(v.t, v.actor, v.nodeId);
    expect(list.map((x) => x.scan)).toEqual([
      { status: 'clean', reason: null, signature: null, released: false, mine: true },
      { status: 'unscannable', reason: 'encrypted', signature: null, released: false, mine: true },
    ]);
    const root = (await f.drive.getRoot(v.t, v.actor)).nodeId;
    const page = await f.drive.listChildren(v.t, v.actor, root, { limit: 10 });
    expect(page.items.every((n) => n.scan !== null)).toBe(true);
    const folder = await f.drive.createFolder(v.t, v.actor, root, 'dossier');
    expect(folder.scan).toBeNull();
  });
});

describe('scan.mine : le client sait s’il est le déposant', () => {
  it('vrai pour le déposant, faux pour un autre membre, sur les nœuds et sur les versions', async () => {
    const { t, actor: alice, root } = await f.tenant();
    const carol: DriveActor = { userId: newId() };
    await f.authz.writeRelations(t, [
      {
        object: { type: 'drive_node', id: root },
        relation: 'editor',
        subject: { type: 'user', id: carol.userId },
      },
    ]);
    const node = await uploadFile(f.drive, t, carol, root, 'carol.bin', randomBytes(30));
    expect((await f.drive.getNode(t, carol, node.nodeId)).scan?.mine).toBe(true);
    expect((await f.drive.getNode(t, alice, node.nodeId)).scan?.mine).toBe(false);
    const forCarol = await f.drive.listChildren(t, carol, root, { limit: 10 });
    const forAlice = await f.drive.listChildren(t, alice, root, { limit: 10 });
    expect(forCarol.items.find((n) => n.nodeId === node.nodeId)?.scan?.mine).toBe(true);
    expect(forAlice.items.find((n) => n.nodeId === node.nodeId)?.scan?.mine).toBe(false);
    expect((await f.drive.listVersions(t, carol, node.nodeId)).map((v) => v.scan.mine)).toEqual([
      true,
    ]);
    expect((await f.drive.listVersions(t, alice, node.nodeId)).map((v) => v.scan.mine)).toEqual([
      false,
    ]);
  });

  it('repli : sans déposant connu (contenu d’avant la 1.3), c’est le propriétaire du fichier', async () => {
    const { t, actor: alice, root } = await f.tenant();
    const node = await uploadFile(f.drive, t, alice, root, 'ancien.bin', randomBytes(30));
    await q('update drive.blobs set created_by = null where tenant_id = $1 and blob_id = $2', [
      t,
      await blobIdOf(f, t, node.nodeId),
    ]);
    const bob: DriveActor = { userId: newId() };
    await f.authz.writeRelations(t, [
      {
        object: { type: 'drive_node', id: root },
        relation: 'viewer',
        subject: { type: 'user', id: bob.userId },
      },
    ]);
    expect((await f.drive.getNode(t, alice, node.nodeId)).scan?.mine).toBe(true);
    expect((await f.drive.getNode(t, bob, node.nodeId)).scan?.mine).toBe(false);
    expect((await f.drive.listVersions(t, alice, node.nodeId))[0]?.scan.mine).toBe(true);
    expect((await f.drive.listVersions(t, bob, node.nodeId))[0]?.scan.mine).toBe(false);
  });
});

describe('libération par le déposant', () => {
  it('refuse un infected, un clean, un pending et un too_large (not-releasable)', async () => {
    for (const verdict of [
      INFECTED,
      { status: 'clean' },
      { status: 'pending' },
      { status: 'unscannable', reason: 'too_large' },
    ] as const) {
      const { t, actor, nodeId } = await fileWith(verdict);
      await expect(f.drive.release(t, actor, nodeId)).rejects.toBeInstanceOf(NotReleasableError);
    }
  });

  it('libère un unscannable, rend la ligne du contenu et reste idempotente', async () => {
    const { t, actor, nodeId, blobId } = await fileWith({ status: 'unscannable', reason: 'bomb' });
    const first = await f.drive.release(t, actor, nodeId);
    expect(first.blobId).toBe(blobId);
    const [row] = await q<{ released_by: string; released_at: Date }>(
      'select released_by::text, released_at from drive.blobs where blob_id = $1',
      [blobId],
    );
    expect(row?.released_by).toBe(actor.userId);
    const again = await f.drive.release(t, actor, nodeId);
    expect(again.node.scan?.released).toBe(true);
  });

  it('libère une version désignée, pas celle d’un autre fichier', async () => {
    const { t, actor, root, nodeId } = await fileWith({ status: 'clean' });
    const old = await uploadFile(f.drive, t, actor, root, 'v.bin', randomBytes(7));
    const blobId = await blobIdOf(f, t, old.nodeId);
    await setVerdict(f, t, blobId, ENCRYPTED);
    const versionId = newId();
    await q(
      `insert into drive.versions (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       values ($1, $2, $3, $4, 7, $5, now())`,
      [t, versionId, nodeId, blobId, actor.userId],
    );
    // Sans versionId, c'est le contenu courant (clean) : rien à libérer.
    await expect(f.drive.release(t, actor, nodeId)).rejects.toBeInstanceOf(NotReleasableError);
    expect((await f.drive.release(t, actor, nodeId, versionId)).blobId).toBe(blobId);
    // Une version qui n'est pas de ce fichier, ou inconnue : même 404.
    await expect(f.drive.release(t, actor, nodeId, newId())).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.drive.release(t, actor, old.nodeId, versionId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it('un autre tenant, un membre sans droit et un identifiant inconnu reçoivent le même 404', async () => {
    const { t, nodeId } = await fileWith(ENCRYPTED);
    const other = await f.tenant();
    const stranger: DriveActor = { userId: newId() };
    for (const [tenant, actor, id] of [
      [other.t, other.actor, nodeId],
      [t, stranger, nodeId],
      [t, stranger, newId()],
    ] as const) {
      await expect(f.drive.release(tenant, actor, id)).rejects.toBeInstanceOf(NotFoundError);
    }
  });

  it('sans course : un verdict qui change entre la lecture et l’écriture n’est pas libéré', async () => {
    const { t, actor, blobId } = await fileWith(ENCRYPTED);
    const db = f.mdb.open('drive');
    const read = await db.withTenant(t, (tx) => releaseStateOf(tx, blobId));
    expect(read).not.toBeNull();
    // Le gestionnaire d'analyse rend un autre verdict (nouvelle génération) avant l'écriture.
    await q(
      `update drive.blobs set scan_seq = scan_seq + 1, scanned_seq = scan_seq + 1,
              scan_status = 'infected', scan_reason = null, scan_signature = 'X.Y' where blob_id = $1`,
      [blobId],
    );
    const done = await db.withTenant(t, (tx) =>
      markReleased(tx, blobId, actor.userId, read ?? { status: 'infected', scannedSeq: null }),
    );
    expect(done).toBe(false);
    const [row] = await q<{ released_at: Date | null }>(
      'select released_at from drive.blobs where blob_id = $1',
      [blobId],
    );
    expect(row?.released_at).toBeNull();
  });

  it('un verdict qui garde son état laisse la libération passer', async () => {
    const { t, actor, blobId } = await fileWith(ENCRYPTED);
    const db = f.mdb.open('drive');
    const read = await db.withTenant(t, (tx) => releaseStateOf(tx, blobId));
    expect(
      await db.withTenant(t, (tx) =>
        markReleased(tx, blobId, actor.userId, read ?? { status: 'infected', scannedSeq: null }),
      ),
    ).toBe(true);
  });
});

describe('éditeur', () => {
  const docx = () => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(36)]);

  async function openable(verdict: Verdict, origin?: 'editor' | 'template') {
    const { t, actor, root } = await f.tenant();
    const node = await uploadFile(f.drive, t, actor, root, 'a.docx', docx());
    const blobId = await blobIdOf(f, t, node.nodeId);
    await setVerdict(f, t, blobId, verdict);
    if (origin !== undefined)
      await q('update drive.blobs set origin = $2 where blob_id = $1', [blobId, origin]);
    return { t, actor, root, nodeId: node.nodeId, blobId };
  }

  async function session(t: TenantId, actor: DriveActor, nodeId: string): Promise<OfficeSession> {
    const { accessToken } = await office.open(t, actor, nodeId);
    const s = await office.resolve(accessToken, nodeId);
    if (s === null) throw new Error('session attendue');
    return s;
  }

  it('ouvrir un téléversement pending est refusé (scan-pending) ; un pending de l’éditeur ou d’un modèle, accepté', async () => {
    const upload = await openable({ status: 'pending' });
    expect(await refusal(office.open(upload.t, upload.actor, upload.nodeId))).toEqual({
      refusal: 'scan-pending',
      reason: null,
    });
    for (const origin of ['editor', 'template'] as const) {
      const ok = await openable({ status: 'pending' }, origin);
      expect((await office.open(ok.t, ok.actor, ok.nodeId)).accessToken).toBeTruthy();
    }
    const blank = await f.tenant();
    const created = await office.create(blank.t, blank.actor, blank.root, {
      kind: 'document',
      name: 'Neuf',
    });
    expect((await office.open(blank.t, blank.actor, created.nodeId)).accessToken).toBeTruthy();
  });

  it('refuse infected et unscannable, même libéré ; accepte clean', async () => {
    const infected = await openable(INFECTED);
    expect(await refusal(office.open(infected.t, infected.actor, infected.nodeId))).toMatchObject({
      refusal: 'file-infected',
    });
    const locked = await openable(ENCRYPTED);
    await f.drive.release(locked.t, locked.actor, locked.nodeId);
    expect(await refusal(office.open(locked.t, locked.actor, locked.nodeId))).toMatchObject({
      refusal: 'file-unscannable',
      reason: 'encrypted',
    });
    const clean = await openable({ status: 'clean' });
    expect((await office.open(clean.t, clean.actor, clean.nodeId)).accessToken).toBeTruthy();
  });

  it('un contenu devenu infected avec un jeton encore valide : info, lecture et enregistrement répondent NotFound', async () => {
    const doc = await openable({ status: 'clean' });
    const s = await session(doc.t, doc.actor, doc.nodeId);
    expect((await office.info(s)).name).toBe('a.docx');
    await readAll((await office.read(s)).body);
    // Le verrou est posé avant que le contenu soit reconnu infecté : l'enregistrement est refusé quand même.
    expect(await office.lock(s, 'L')).toEqual({ ok: true });
    await setVerdict(f, doc.t, doc.blobId, INFECTED);
    await expect(office.info(s)).rejects.toBeInstanceOf(NotFoundError);
    await expect(office.read(s)).rejects.toBeInstanceOf(NotFoundError);
    const body = docx();
    const bytes = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(body);
        c.close();
      },
    });
    await expect(office.save(s, 'L', bytes, body.length)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('un enregistrement avec un autre verrou sur un contenu devenu infected répond NotFound, pas un conflit de verrou', async () => {
    const doc = await openable({ status: 'clean' });
    const s = await session(doc.t, doc.actor, doc.nodeId);
    expect(await office.lock(s, 'L')).toEqual({ ok: true });
    await setVerdict(f, doc.t, doc.blobId, INFECTED);
    const body = docx();
    const bytes = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(body);
        c.close();
      },
    });
    await expect(office.save(s, 'AUTRE', bytes, body.length)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('un contenu pending d’un téléversement avec un jeton valide : info et lecture refusées', async () => {
    const doc = await openable({ status: 'clean' });
    const s = await session(doc.t, doc.actor, doc.nodeId);
    await setVerdict(f, doc.t, doc.blobId, { status: 'pending' });
    await expect(office.info(s)).rejects.toBeInstanceOf(NotFoundError);
  });
});
