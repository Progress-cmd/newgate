import { createHash, randomBytes } from 'node:crypto';
import { newId } from '@newgate/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DriveActor, MAX_TICKET_USES, NotFoundError } from '../src/index.ts';
import { type DriveFixture, readAll, startDriveFixture, uploadFile } from './support.ts';

let f: DriveFixture;

beforeAll(async () => {
  f = await startDriveFixture();
});

afterAll(async () => {
  await f.close();
});

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** Le ticket contenu dans l'URL renvoyée par issueDownload. */
const ticketOf = (url: string) => url.replace('/api/v1/drive/downloads/', '');

async function fileWith(name: string, bytes: Uint8Array) {
  const { t, actor, root } = await f.tenant();
  const node = await uploadFile(f.drive, t, actor, root, name, bytes);
  const { url, expiresAt } = await f.drive.issueDownload(t, actor, node.nodeId);
  return { t, actor, root, node, url, expiresAt, ticket: ticketOf(url) };
}

const SECURITY_HEADERS = {
  'content-type': 'application/octet-stream',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'cache-control': 'private, no-store',
};

describe('drive downloads', () => {
  it('serves the exact content through a short-lived ticket', async () => {
    const bytes = randomBytes(7 * 2 ** 20 + 5);
    const { url, expiresAt, ticket } = await fileWith('données.bin', bytes);
    expect(url).toMatch(/^\/api\/v1\/drive\/downloads\/[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
    const ttl = Date.parse(expiresAt) - Date.now();
    expect(ttl).toBeGreaterThan(4 * 60_000);
    expect(ttl).toBeLessThanOrEqual(5 * 60_000);
    const res = await f.drive.openDownload(ticket, {});
    expect(res?.status).toBe(200);
    expect(sha(await readAll(res?.body ?? null))).toBe(sha(bytes));
  });

  it.each([
    ['page.html', `attachment; filename="page.html"; filename*=UTF-8''page.html`],
    ['image.svg', `attachment; filename="image.svg"; filename*=UTF-8''image.svg`],
  ])('serves %s as an inert attachment, never as a page', async (name, disposition) => {
    const bytes = Buffer.from('<script>alert(1)</script>');
    const { ticket } = await fileWith(name, bytes);
    const res = await f.drive.openDownload(ticket, {});
    expect(res?.headers).toEqual({
      ...SECURITY_HEADERS,
      'content-disposition': disposition,
      'content-length': String(bytes.length),
      etag: `"${sha(bytes)}"`,
      'accept-ranges': 'bytes',
    });
    await readAll(res?.body ?? null);
  });

  it('answers a single range with 206 and an exact Content-Range', async () => {
    const bytes = randomBytes(100);
    const { ticket } = await fileWith('plage.bin', bytes);
    const res = await f.drive.openDownload(ticket, { range: 'bytes=10-19' });
    expect(res?.status).toBe(206);
    expect(res?.headers['content-range']).toBe('bytes 10-19/100');
    expect(res?.headers['content-length']).toBe('10');
    expect((await readAll(res?.body ?? null)).equals(bytes.subarray(10, 20))).toBe(true);
    const suffix = await f.drive.openDownload(ticket, { range: 'bytes=-5' });
    expect(suffix?.headers['content-range']).toBe('bytes 95-99/100');
    expect((await readAll(suffix?.body ?? null)).equals(bytes.subarray(95))).toBe(true);
  });

  it('honours If-Range and ignores several ranges', async () => {
    const bytes = randomBytes(100);
    const { ticket } = await fileWith('if-range.bin', bytes);
    const stale = await f.drive.openDownload(ticket, { range: 'bytes=0-9', ifRange: '"autre"' });
    expect(stale?.status).toBe(200);
    expect((await readAll(stale?.body ?? null)).length).toBe(100);
    const fresh = await f.drive.openDownload(ticket, {
      range: 'bytes=0-9',
      ifRange: `"${sha(bytes)}"`,
    });
    expect(fresh?.status).toBe(206);
    await readAll(fresh?.body ?? null);
    const several = await f.drive.openDownload(ticket, { range: 'bytes=0-1,5-6' });
    expect(several?.status).toBe(200);
    await readAll(several?.body ?? null);
  });

  it('answers 416 with the security headers to an unsatisfiable range', async () => {
    const { ticket } = await fileWith('court.bin', randomBytes(100));
    const res = await f.drive.openDownload(ticket, { range: 'bytes=100-' });
    expect(res?.status).toBe(416);
    expect(res?.body).toBeNull();
    expect(res?.headers).toMatchObject({ ...SECURITY_HEADERS, 'content-range': 'bytes */100' });
  });

  it('refuses an expired, forged or foreign-prefixed ticket', async () => {
    const { t, ticket } = await fileWith('a.txt', randomBytes(3));
    const other = await fileWith('b.txt', randomBytes(3));
    const [, secret = ''] = ticket.split('.');
    const forged = `${ticket.slice(0, -1)}${ticket.endsWith('A') ? 'B' : 'A'}`;
    expect(await f.drive.openDownload(forged, {})).toBeNull();
    expect(await f.drive.openDownload(`${other.t}.${secret}`, {})).toBeNull();
    expect(await f.drive.openDownload('pas-un-ticket', {})).toBeNull();
    // Bien formé, mais l'UUID nul n'est pas un tenant.
    const nil = '00000000-0000-0000-0000-000000000000';
    expect(await f.drive.openDownload(`${nil}.${secret}`, {})).toBeNull();
    expect(await f.drive.openDownload(`${t}.${secret}x`, {})).toBeNull();
    await f.mdb.env.superuser.query(
      `update drive.download_tickets set expires_at = now() - interval '1 second'
        where tenant_id = $1`,
      [t],
    );
    expect(await f.drive.openDownload(ticket, {})).toBeNull();
  });

  it('stores only the SHA-256 of the ticket', async () => {
    const { t, ticket } = await fileWith('secret.txt', randomBytes(3));
    const { rows } = await f.mdb.env.superuser.query<{ row: string }>(
      `select row_to_json(d)::text as row from drive.download_tickets d where tenant_id = $1`,
      [t],
    );
    expect(rows).toHaveLength(1);
    const [, secret = ''] = ticket.split('.');
    expect(rows[0]?.row).not.toContain(secret);
    const { rows: hashes } = await f.mdb.env.superuser.query<{ h: string }>(
      `select encode(ticket_hash, 'hex') as h from drive.download_tickets where tenant_id = $1`,
      [t],
    );
    expect(hashes[0]?.h).toBe(createHash('sha256').update(ticket).digest('hex'));
  });

  it('rechecks the file and the account when the ticket is used', async () => {
    const trashed = await fileWith('corbeille.txt', randomBytes(3));
    await f.drive.trash(trashed.t, trashed.actor, trashed.node.nodeId);
    expect(await f.drive.openDownload(trashed.ticket, {})).toBeNull();
    const blocked = await fileWith('compte.txt', randomBytes(3));
    f.disabled.add(blocked.actor.userId);
    expect(await f.drive.openDownload(blocked.ticket, {})).toBeNull();
  });

  it(`stops serving a ticket after ${String(MAX_TICKET_USES)} requests`, async () => {
    const { ticket } = await fileWith('compté.txt', randomBytes(3));
    for (let i = 0; i < MAX_TICKET_USES; i++) {
      const res = await f.drive.openDownload(ticket, {});
      expect(res?.status).toBe(200);
      await readAll(res?.body ?? null);
    }
    expect(await f.drive.openDownload(ticket, {})).toBeNull();
  });

  it('issues a ticket only for a file the actor may read', async () => {
    const { t, actor, root, node } = await fileWith('privé.txt', randomBytes(3));
    const carol: DriveActor = { userId: newId() };
    await expect(f.drive.issueDownload(t, carol, node.nodeId)).rejects.toThrow(NotFoundError);
    await expect(f.drive.issueDownload(t, actor, root)).rejects.toThrow(NotFoundError);
  });
});
