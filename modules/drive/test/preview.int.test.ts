import { createHash, randomBytes } from 'node:crypto';
import { newId, type TenantId } from '@newgate/platform';
import { assertRlsCoverage } from '@newgate/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type DriveActor,
  type DriveApi,
  NotFoundError,
  PREVIEW_TICKET_MAX_USES,
  PREVIEW_TICKET_TTL_SECONDS,
  PreviewUnavailableError,
  ScanBlockedError,
  sniffMedia,
} from '../src/index.ts';
import { useTicket } from '../src/infra/tickets.ts';
import {
  blobIdOf,
  type DriveFixture,
  readAll,
  setVerdict,
  startDriveFixture,
  uploadFile,
} from './support.ts';

const CONTENT = 'https://content.example.test';

let f: DriveFixture;
/** Le drive avec une origine de contenu ; `f.drive` n'en a pas. */
let drive: DriveApi;

beforeAll(async () => {
  f = await startDriveFixture();
  drive = f.makeDrive(1024 * 2 ** 20, CONTENT);
});

afterAll(async () => {
  await f.close();
});

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Un PNG d'un pixel carré : assez pour la reconnaissance du type et des dimensions. */
const png = (tail = 16) =>
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    Buffer.from('0000000100000001', 'hex'),
    randomBytes(tail),
  ]);
const pdf = () => Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(16)]);

/** Déclare le contenu sain et écrit son type d'après ses octets, comme le gestionnaire d'analyse. */
async function analysed(t: TenantId, blobId: string, bytes: Uint8Array): Promise<void> {
  await setVerdict(f, t, blobId, { status: 'clean' });
  const media = sniffMedia(bytes);
  await f.mdb.env.superuser.query(
    'update drive.blobs set media_type = $3, media_pixels = $4 where tenant_id = $1 and blob_id = $2',
    [t, blobId, media?.type ?? null, media?.pixels ?? null],
  );
}

async function fileOf(bytes: Uint8Array, name = 'image.png') {
  const { t, actor, root } = await f.tenant();
  const node = await uploadFile(drive, t, actor, root, name, bytes);
  const blobId = await blobIdOf(f, t, node.nodeId);
  await analysed(t, blobId, bytes);
  return { t, actor, root, node, blobId };
}

const ticketOf = (url: string) => url.slice(url.indexOf('#t=') + 3);

async function previewed(bytes: Uint8Array = png(), name?: string) {
  const file = await fileOf(bytes, name);
  const issued = await drive.issuePreview(file.t, file.actor, file.node.nodeId);
  return { ...file, ...issued, ticket: ticketOf(issued.url) };
}

/** Sert le ticket et consomme le corps. */
async function served(ticket: string, range?: string, ifRange?: string) {
  const res = await drive.openPreview(ticket, range, ifRange === undefined ? {} : { ifRange });
  if (res === null) return null;
  return { ...res, bytes: res.body === null ? Buffer.alloc(0) : await readAll(res.body) };
}

/** Un nouveau contenu devient le courant ; l'ancien reste une version si `keep`. */
async function replaceContent(t: TenantId, nodeId: string, keep: boolean): Promise<void> {
  const blobId = newId();
  const bytes = png();
  if (keep) {
    await f.mdb.env.superuser.query(
      `insert into drive.versions (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       select tenant_id, $3, node_id, blob_id, size_bytes, owner_id, created_at
         from drive.nodes where tenant_id = $1 and node_id = $2`,
      [t, nodeId, newId()],
    );
  }
  await f.mdb.env.superuser.query(
    `insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256) values ($1, $2, $3, $4)`,
    [t, blobId, bytes.length, createHash('sha256').update(bytes).digest()],
  );
  await f.mdb.env.superuser.query(
    'update drive.nodes set blob_id = $3, size_bytes = $4 where tenant_id = $1 and node_id = $2',
    [t, nodeId, blobId, bytes.length],
  );
}

describe('preview tickets: issuance', () => {
  it('gives the page of the recognised kind, the ticket in the fragment, for ten minutes', async () => {
    const image = await previewed();
    expect(PREVIEW_TICKET_TTL_SECONDS).toBe(600);
    expect(image.kind).toBe('image');
    expect(image.url).toMatch(
      /^https:\/\/content\.example\.test\/v\/image\.html#t=[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/,
    );
    const ttl = Date.parse(image.expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);
    const doc = await previewed(pdf(), 'doc.pdf');
    expect(doc.kind).toBe('pdf');
    expect(doc.url.startsWith(`${CONTENT}/v/pdf.html#t=`)).toBe(true);
    const note = await previewed(Buffer.from('# Été\n'), 'note.md');
    expect(note.kind).toBe('text');
    expect(note.url.startsWith(`${CONTENT}/v/text.html#t=`)).toBe(true);
    const read = await served(note.ticket);
    expect(read?.mediaType).toBe('text/plain');
    expect(read?.bytes.toString()).toBe('# Été\n');
  });

  it('stores only the SHA-256 of the ticket, as a preview ticket', async () => {
    const { t, ticket } = await previewed();
    const { rows } = await f.mdb.env.superuser.query<{ purpose: string; h: string; row: string }>(
      `select purpose, encode(ticket_hash, 'hex') as h, row_to_json(d)::text as row
         from drive.download_tickets d where tenant_id = $1`,
      [t],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'preview', h: sha(Buffer.from(ticket)) });
    expect(rows[0]?.row).not.toContain(ticket.split('.')[1]);
  });

  it('refuses what has no preview, by status (409) or by format (422)', async () => {
    const { t, actor, node, blobId } = await fileOf(png());
    const refusal = () =>
      drive.issuePreview(t, actor, node.nodeId).then(undefined, (e: unknown) => e);
    for (const [verdict, expected] of [
      [{ status: 'pending' }, 'scan-pending'],
      [{ status: 'infected', signature: 'Test.Signature' }, 'file-infected'],
      [{ status: 'unscannable', reason: 'encrypted' }, 'file-unscannable'],
    ] as const) {
      await setVerdict(f, t, blobId, verdict);
      const error = await refusal();
      expect(error).toBeInstanceOf(ScanBlockedError);
      expect((error as ScanBlockedError).refusal).toBe(expected);
    }
    // Libéré : téléchargeable, jamais prévisualisable.
    await drive.release(t, actor, node.nodeId);
    expect(await refusal()).toBeInstanceOf(ScanBlockedError);

    const text = await fileOf(Buffer.from('<svg onload="x()"/>\0'), 'image.png');
    const format = await drive
      .issuePreview(text.t, text.actor, text.node.nodeId)
      .then(undefined, (e: unknown) => e);
    expect(format).toBeInstanceOf(PreviewUnavailableError);
    expect((format as PreviewUnavailableError).reason).toBe('format');
  });

  it('is issued only for a file the actor may read, and only with a content origin', async () => {
    const { t, actor, root, node } = await fileOf(png());
    const carol: DriveActor = { userId: newId() };
    await expect(drive.issuePreview(t, carol, node.nodeId)).rejects.toThrow(NotFoundError);
    await expect(drive.issuePreview(t, actor, root)).rejects.toThrow(NotFoundError);
    await expect(drive.issuePreview(t, actor, node.nodeId, newId())).rejects.toThrow(NotFoundError);
    // Aperçus désactivés : le même refus avant toute lecture, pour un élément connu comme inconnu.
    for (const [who, nodeId] of [
      [actor, node.nodeId],
      [carol, node.nodeId],
      [actor, newId()],
    ] as const) {
      const error = await f.drive.issuePreview(t, who, nodeId).then(undefined, (e: unknown) => e);
      expect(error).toBeInstanceOf(PreviewUnavailableError);
      expect((error as PreviewUnavailableError).reason).toBe('disabled');
    }
  });

  it('tells on each node whether it has a preview', async () => {
    const { t, actor, root, node, blobId } = await fileOf(png());
    const preview = async (d: DriveApi = drive) => (await d.getNode(t, actor, node.nodeId)).preview;
    expect(await preview()).toBe('image');
    expect(await preview(f.drive)).toBeNull();
    expect((await drive.getNode(t, actor, root)).preview).toBeNull();
    const { items } = await drive.listChildren(t, actor, root, { limit: 10 });
    expect(items.map((n) => n.preview)).toEqual(['image']);
    await drive.trash(t, actor, node.nodeId);
    const trash = await drive.listTrash(t, actor, { limit: 10 });
    expect(trash.items.map((n) => n.preview)).toEqual([null]);
    await drive.restore(t, actor, node.nodeId);
    await setVerdict(f, t, blobId, { status: 'pending' });
    expect(await preview()).toBeNull();
  });
});

describe('preview tickets: service', () => {
  it('serves the exact bytes with the recognised type, whatever the name, and the headers of D-94', async () => {
    const bytes = png(100);
    const { ticket } = await previewed(bytes, 'facture.pdf');
    const res = await served(ticket);
    expect(res?.status).toBe(200);
    expect(res?.mediaType).toBe('image/png');
    expect(res?.headers).toEqual({
      'content-type': 'image/png',
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      etag: `"${sha(bytes)}"`,
      'accept-ranges': 'bytes',
      'content-length': String(bytes.length),
    });
    expect(res?.bytes.equals(bytes)).toBe(true);
  });

  it('serves a single range with 206, 416 beyond the content, and honours If-Range', async () => {
    const bytes = png(76);
    const { ticket } = await previewed(bytes);
    const part = await served(ticket, 'bytes=10-19');
    expect(part?.status).toBe(206);
    expect(part?.headers['content-range']).toBe(`bytes 10-19/${String(bytes.length)}`);
    expect(part?.bytes.equals(bytes.subarray(10, 20))).toBe(true);
    const beyond = await served(ticket, `bytes=${String(bytes.length)}-`);
    expect(beyond?.status).toBe(416);
    expect(beyond?.headers).toMatchObject({
      'content-range': `bytes */${String(bytes.length)}`,
      'cache-control': 'no-store',
      'content-security-policy': "sandbox; default-src 'none'",
    });
    expect((await served(ticket, 'bytes=0-9', '"autre"'))?.status).toBe(200);
    expect((await served(ticket, 'bytes=0-9', `"${sha(bytes)}"`))?.status).toBe(206);
    expect((await served(ticket, 'bytes=0-1,5-6'))?.status).toBe(200);
  });

  it('stays bound to its content: a saved content is not served, unless the old one is a version', async () => {
    const bytes = png();
    const kept = await previewed(bytes);
    await replaceContent(kept.t, kept.node.nodeId, true);
    expect((await served(kept.ticket))?.bytes.equals(bytes)).toBe(true);
    const gone = await previewed();
    await replaceContent(gone.t, gone.node.nodeId, false);
    expect(await served(gone.ticket)).toBeNull();
  });

  it(`stops after ${String(512)} requests`, async () => {
    expect(PREVIEW_TICKET_MAX_USES).toBe(512);
    const { ticket } = await previewed();
    for (let i = 0; i < PREVIEW_TICKET_MAX_USES; i++) {
      expect((await served(ticket))?.status).toBe(200);
    }
    expect(await served(ticket)).toBeNull();
  }, 60_000);

  it('does not count a request the caller refuses to admit', async () => {
    const { t, actor, ticket } = await previewed();
    const busy = new Error('saturé');
    const seen: string[] = [];
    await expect(
      drive.openPreview(ticket, undefined, {
        admit: (userKey) => {
          seen.push(userKey);
          throw busy;
        },
      }),
    ).rejects.toBe(busy);
    expect(seen).toEqual([`${t}:${actor.userId}`]);
    const { rows } = await f.mdb.env.superuser.query<{ uses: number }>(
      'select uses from drive.download_tickets where tenant_id = $1',
      [t],
    );
    expect(rows[0]?.uses).toBe(0);
  });

  // L'empreinte porte sur le ticket entier : changer le préfixe d'un ticket émis donne 404 même sans cloisonnement.
  // Ici une ligne du tenant répond à l'empreinte d'un ticket préfixé d'un autre tenant.
  it('does not see the row of another tenant, even one that matches the presented ticket', async () => {
    const { t, ticket } = await previewed();
    const other = await previewed();
    const secret = randomBytes(32).toString('base64url');
    const digest = (value: string) => createHash('sha256').update(value).digest();
    const planted = digest(`${other.t}.${secret}`);
    await f.mdb.env.superuser.query(
      `insert into drive.download_tickets (tenant_id, ticket_hash, user_id, node_id, blob_id, purpose, expires_at)
       select tenant_id, $2, user_id, node_id, blob_id, purpose, expires_at
         from drive.download_tickets where tenant_id = $1 and ticket_hash = $3`,
      [t, planted, digest(ticket)],
    );
    expect(await served(`${other.t}.${secret}`)).toBeNull();
    // Les contrôles suivants (droits, compte) refuseraient aussi et masqueraient un cloisonnement absent : la
    // ligne est donc demandée comme openPreview le fait, au nom du tenant du préfixe.
    const seen = await f.mdb
      .open('drive')
      .withTenant(other.t, (tx) => useTicket(tx, planted, PREVIEW_TICKET_MAX_USES, 'preview'));
    expect(seen).toBeNull();
    // Témoin : la même ligne, à l'empreinte du préfixe de son tenant, sert.
    await f.mdb.env.superuser.query(
      'update drive.download_tickets set ticket_hash = $2 where ticket_hash = $1',
      [planted, digest(`${t}.${secret}`)],
    );
    expect((await served(`${t}.${secret}`))?.status).toBe(200);
  });

  it('refuses an expired or forged ticket, and a download ticket', async () => {
    const { t, actor, node, ticket } = await previewed();
    const [, secret = ''] = ticket.split('.');
    const forged = `${ticket.slice(0, -1)}${ticket.endsWith('A') ? 'B' : 'A'}`;
    for (const wrong of [forged, 'pas-un-ticket', `${t}.${secret}x`]) {
      expect(await served(wrong)).toBeNull();
    }
    const { url } = await drive.issueDownload(t, actor, node.nodeId);
    expect(await served(url.replace('/api/v1/drive/downloads/', ''))).toBeNull();
    expect(await drive.openDownload(ticket, {})).toBeNull();
    await f.mdb.env.superuser.query(
      `update drive.download_tickets set expires_at = now() - interval '1 second' where tenant_id = $1`,
      [t],
    );
    expect(await served(ticket)).toBeNull();
  });

  it('rechecks the status of the content of the ticket, the file and the account at each use', async () => {
    const rescanned = await previewed();
    expect(await served(rescanned.ticket)).not.toBeNull();
    await setVerdict(f, rescanned.t, rescanned.blobId, {
      status: 'infected',
      signature: 'Test.Signature',
    });
    expect(await served(rescanned.ticket)).toBeNull();

    // La version du ticket, devenue infectée, alors que le contenu courant est sain.
    const version = await previewed();
    await replaceContent(version.t, version.node.nodeId, true);
    await analysed(version.t, await blobIdOf(f, version.t, version.node.nodeId), png());
    await setVerdict(f, version.t, version.blobId, { status: 'pending' });
    expect(await served(version.ticket)).toBeNull();

    const trashed = await previewed();
    await drive.trash(trashed.t, trashed.actor, trashed.node.nodeId);
    expect(await served(trashed.ticket)).toBeNull();

    const revoked = await previewed();
    await f.authz.deleteRelations(revoked.t, [
      {
        object: { type: 'drive_node', id: revoked.root },
        relation: 'owner',
        subject: { type: 'user', id: revoked.actor.userId },
      },
    ]);
    expect(await served(revoked.ticket)).toBeNull();

    const blocked = await previewed();
    f.disabled.add(blocked.actor.userId);
    expect(await served(blocked.ticket)).toBeNull();
  });
});

describe('daily usage counters', () => {
  const stats = async (t: TenantId) =>
    (
      await f.mdb.env.superuser.query<{
        today: boolean;
        downloads: number;
        image: number;
        pdf: number;
        text: number;
      }>(
        `select (day = (now() at time zone 'utc')::date) as today, downloads::int,
                previews_image::int as image, previews_pdf::int as pdf, previews_text::int as text
           from drive.daily_stats where tenant_id = $1`,
        [t],
      )
    ).rows;

  it('counts each issued ticket in the UTC day, whatever the number of requests', async () => {
    const { t, actor, root, node, ticket } = await previewed();
    await served(ticket);
    await served(ticket, 'bytes=0-1');
    expect(await stats(t)).toEqual([{ today: true, downloads: 0, image: 1, pdf: 0, text: 0 }]);
    await drive.issueDownload(t, actor, node.nodeId);
    const bytes = pdf();
    const doc = await uploadFile(drive, t, actor, root, 'doc.pdf', bytes);
    await analysed(t, await blobIdOf(f, t, doc.nodeId), bytes);
    await drive.issuePreview(t, actor, doc.nodeId);
    expect(await stats(t)).toEqual([{ today: true, downloads: 1, image: 1, pdf: 1, text: 0 }]);
    const words = Buffer.from('# Une note\n');
    const note = await uploadFile(drive, t, actor, root, 'note.md', words);
    await analysed(t, await blobIdOf(f, t, note.nodeId), words);
    await drive.issuePreview(t, actor, note.nodeId);
    expect(await stats(t)).toEqual([{ today: true, downloads: 1, image: 1, pdf: 1, text: 1 }]);
  });

  it('counts nothing for a refused ticket', async () => {
    const { t, actor, node, blobId } = await fileOf(png());
    await setVerdict(f, t, blobId, { status: 'infected', signature: 'Test.Signature' });
    await expect(drive.issuePreview(t, actor, node.nodeId)).rejects.toThrow(ScanBlockedError);
    expect(await stats(t)).toEqual([]);
  });

  it('isolates every table of the module', async () => {
    await assertRlsCoverage(f.mdb.env.superuser, 'drive');
  });

  // Une ligne par photo parcourue : sans ménage, la table ne ferait que grossir.
  it('forgets the expired tickets of the tenant when it issues a new one, and only those', async () => {
    const mine = await previewed();
    const other = await previewed();
    const live = await drive.issuePreview(mine.t, mine.actor, mine.node.nodeId);
    const expire = (t: TenantId, ticket: string) =>
      f.mdb.env.superuser.query(
        "update drive.download_tickets set expires_at = now() - interval '1 second' where tenant_id = $1 and ticket_hash = $2",
        [t, createHash('sha256').update(ticket).digest()],
      );
    const count = async (t: TenantId) =>
      Number(
        (
          await f.mdb.env.superuser.query<{ n: string }>(
            'select count(*) as n from drive.download_tickets where tenant_id = $1',
            [t],
          )
        ).rows[0]?.n,
      );
    await expire(mine.t, mine.ticket);
    await expire(other.t, other.ticket);
    await drive.issueDownload(mine.t, mine.actor, mine.node.nodeId);
    expect(await count(mine.t)).toBe(2);
    expect(await count(other.t)).toBe(1);
    expect((await served(ticketOf(live.url)))?.status).toBe(200);
  });
});
