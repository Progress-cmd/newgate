import { readFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import {
  blobKey,
  createDriveScanAdmin,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
} from '@newgate/module-drive';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId } from '@newgate/platform';
import { createTokenVerifier } from '@newgate/platform/http';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3, type TestS3 } from '@newgate/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCoreApp } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const logLines: string[] = [];
const logger = pino({ level: 'info' }, { write: (line: string) => void logLines.push(line) });

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let privateKey: KeyPair['privateKey'];
let verifier: ReturnType<typeof createTokenVerifier>;
let mdb: ModuleTestDatabase;
let s3: TestS3;
let storage: ReturnType<typeof createS3BlobStorage>;
let modules: CoreModules;
let app: FastifyInstance;
let A: string;
let B: string;

interface Who {
  sub: string;
  tenant: string;
  email: string;
}
const alice: Who = { sub: newId(), tenant: '', email: 'alice@acme.test' };
const carol: Who = { sub: newId(), tenant: '', email: 'carol@acme.test' };
const bob: Who = { sub: newId(), tenant: '', email: 'bob@globex.test' };
const dora: Who = { sub: newId(), tenant: '', email: 'dora@acme.test' };

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  verifier = createTokenVerifier({
    issuer: ISSUER,
    audience: 'newgate-api',
    keys: createLocalJWKSet({ keys: [jwk] }),
  });
  [mdb, s3] = await Promise.all([
    startModuleTestDatabase({
      modules: [
        { module: 'tenancy', migrationsDir: TENANCY_MIGRATIONS_DIR },
        { module: 'identity', migrationsDir: IDENTITY_MIGRATIONS_DIR },
        { module: 'authz', migrationsDir: AUTHZ_MIGRATIONS_DIR },
        { module: 'drive', migrationsDir: DRIVE_MIGRATIONS_DIR },
      ],
    }),
    startS3(),
  ]);
  storage = createS3BlobStorage({
    endpoint: s3.endpoint,
    region: s3.region,
    bucket: 'newgate-core-test',
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  });
  await storage.ensureBucket();
  modules = composeModules(['tenancy', 'identity', 'authz', 'drive'], (m) => mdb.open(m), {
    storage,
    maxUploadBytes: 2 ** 20,
  });
  const tenancy = modules.tenancy;
  if (tenancy === undefined) throw new Error('tenancy absent');
  A = (await tenancy.createTenant({ kind: 'organization', name: 'Acme', planId: 'business' }))
    .tenantId;
  B = (await tenancy.createTenant({ kind: 'organization', name: 'Globex', planId: 'pro' }))
    .tenantId;
  alice.tenant = A;
  carol.tenant = A;
  dora.tenant = A;
  bob.tenant = B;
  app = await buildCoreApp({ modules, verifier, logger });
});

afterAll(async () => {
  await app.close();
  storage.close();
  await Promise.all([mdb.close(), s3.stop()]);
});

async function token(who: Who): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ typ: 'Bearer', tenant_id: who.tenant, email: who.email })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(who.sub)
    .setIssuer(ISSUER)
    .setAudience('newgate-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
}

type Method = NonNullable<InjectOptions['method']>;

async function call(
  who: Who | null,
  method: Method,
  url: string,
  extra: {
    json?: unknown;
    payload?: Buffer | Readable;
    headers?: Record<string, string>;
    target?: FastifyInstance;
  } = {},
) {
  const headers: Record<string, string> = { ...extra.headers };
  if (who !== null) headers.authorization = `Bearer ${await token(who)}`;
  const res = await (extra.target ?? app).inject({
    method,
    url: `/api/v1${url}`,
    headers,
    ...(extra.json === undefined ? {} : { payload: extra.json as object }),
    ...(extra.payload === undefined ? {} : { payload: extra.payload }),
  });
  const json = res.headers['content-type']?.toString().includes('json')
    ? (JSON.parse(res.body) as Record<string, unknown> & { type?: string })
    : {};
  return { res, json };
}

const ok = async (who: Who, method: Method, url: string, json?: unknown) => {
  const { res, json: body } = await call(who, method, url, json === undefined ? {} : { json });
  if (res.statusCode >= 300)
    throw new Error(`${method} ${url} → ${String(res.statusCode)} ${res.body}`);
  return body;
};

const rootOf = async (who: Who) => (await ok(who, 'GET', '/drive/root')).nodeId as string;

async function uploadVia(who: Who, parentId: string, name: string, bytes: Buffer) {
  const { uploadId } = (await ok(who, 'POST', '/drive/uploads', {
    parentId,
    name,
    sizeBytes: bytes.length,
  })) as { uploadId: string };
  const { res, json } = await call(who, 'PUT', `/drive/uploads/${uploadId}/content`, {
    payload: bytes,
    headers: { 'content-type': 'application/octet-stream' },
  });
  return { res, json, uploadId };
}

/** Un dossier, un fichier, une session et un ticket d'Alice, pour éprouver chaque route. */
async function aliceFixtures() {
  const root = await rootOf(alice);
  const folder = (await ok(alice, 'POST', '/drive/folders', {
    parentId: root,
    name: `f-${newId()}`,
  })) as { nodeId: string };
  const file = await uploadVia(alice, folder.nodeId, 'a.txt', Buffer.from('abc'));
  const session = (await ok(alice, 'POST', '/drive/uploads', {
    parentId: folder.nodeId,
    name: 'b.txt',
    sizeBytes: 3,
  })) as { uploadId: string };
  const fileId = file.json.nodeId as string;
  // Sans éditeur, rien ne crée encore de version par l'API : on en pose une, au contenu distinct.
  const version = newId();
  const blob = newId();
  const old = Buffer.from('ancien');
  const { sha256 } = await storage.put(
    blobKey(alice.tenant, blob),
    Readable.toWeb(Readable.from([old])) as ReadableStream<Uint8Array>,
    old.length,
  );
  await mdb.env.superuser.query(
    `with b as (insert into drive.blobs (tenant_id, blob_id, size_bytes, sha256)
                values ($1, $2, $3, $4)),
          u as (update drive.usage set used_bytes = used_bytes + $3 where tenant_id = $1)
     select 1`,
    [alice.tenant, blob, old.length, sha256],
  );
  await mdb.env.superuser.query(
    `insert into drive.versions
       (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
     select tenant_id, $2, node_id, $3, $4, owner_id, created_at
       from drive.nodes where node_id = $1`,
    [fileId, version, blob, old.length],
  );
  return {
    root,
    folder: folder.nodeId,
    file: fileId,
    version,
    session: session.uploadId,
  };
}

type Route = [method: Method, url: string, body?: unknown];

const aText = {
  ...{ session: 'x', contentId: newId(), text: 'x' },
  format: { bom: false, lineEnding: 'lf' },
};

function routes(f: Awaited<ReturnType<typeof aliceFixtures>>): Route[] {
  return [
    ['GET', '/drive/root'],
    ['GET', '/drive/usage'],
    ['GET', `/drive/nodes/${f.folder}`],
    ['GET', `/drive/nodes/${f.folder}/children`],
    ['POST', '/drive/folders', { parentId: f.folder, name: 'x' }],
    ['POST', '/drive/folders/ensure', { parentId: f.folder, paths: ['y'] }],
    ['PATCH', `/drive/nodes/${f.file}`, { name: 'z.txt' }],
    ['DELETE', `/drive/nodes/${f.file}`],
    ['GET', '/drive/trash'],
    ['POST', `/drive/nodes/${f.file}/restore`],
    ['DELETE', '/drive/trash'],
    ['POST', '/drive/uploads', { parentId: f.folder, name: 'c.txt', sizeBytes: 1 }],
    ['PUT', `/drive/uploads/${f.session}/content`],
    ['DELETE', `/drive/uploads/${f.session}`],
    ['POST', `/drive/nodes/${f.file}/download`],
    ['POST', `/drive/nodes/${f.folder}/documents`, { kind: 'document', name: 'x' }],
    ['POST', `/drive/nodes/${f.folder}/documents`, { kind: 'markdown', name: 'x' }],
    ['GET', `/drive/nodes/${f.file}/text`],
    ['POST', `/drive/nodes/${f.file}/text/session`, {}],
    ['PUT', `/drive/nodes/${f.file}/text/session`, { session: 'x' }],
    ['PUT', `/drive/nodes/${f.file}/text`, aText],
    ['GET', `/drive/nodes/${f.file}/versions`],
    ['POST', `/drive/nodes/${f.file}/versions/${f.version}/download`],
    ['POST', `/drive/nodes/${f.file}/versions/${f.version}/restore`],
    ['POST', `/drive/nodes/${f.file}/release`, {}],
    ['POST', '/drive/archives', { nodeIds: [f.folder] }],
    ['POST', '/drive/extractions', { nodeId: f.file }],
    ['POST', '/drive/compressions', { nodeIds: [f.folder] }],
    ['POST', '/drive/copies', { nodeId: f.folder }],
    ['POST', '/drive/protections', { nodeId: f.file, name: 'b.pdf', password: 'x'.repeat(12) }],
    ['POST', '/drive/unprotections', { nodeId: f.file, name: 'b.pdf', password: 'x' }],
    ['GET', '/drive/archive-jobs'],
    ['POST', `/drive/archive-jobs/${newId()}/cancellation`],
    ['DELETE', `/drive/archive-jobs/${newId()}`],
    ['GET', '/drive/search?q=a'],
    ['GET', '/drive/recent'],
    ['GET', '/drive/favorites'],
    ['PUT', `/drive/nodes/${f.file}/favorite`],
    ['DELETE', `/drive/nodes/${f.file}/favorite`],
    ['GET', '/drive/shared'],
    ['GET', `/drive/nodes/${f.folder}/shares`],
    [
      'PUT',
      `/drive/nodes/${f.folder}/shares`,
      { subject: { type: 'user', id: newId() }, permission: 'viewer' },
    ],
    ['DELETE', `/drive/nodes/${f.folder}/shares/user/${newId()}`],
    ['GET', '/members?q=a'],
  ];
}

/** Routes qui désignent un objet d'Alice par son identifiant. */
const targetsAlice = (url: string, f: Awaited<ReturnType<typeof aliceFixtures>>) =>
  [f.folder, f.file, f.session].some((id) => url.includes(id)) ||
  url === '/drive/folders' ||
  url === '/drive/folders/ensure' ||
  url === '/drive/archives' ||
  url === '/drive/extractions' ||
  url === '/drive/compressions' ||
  url === '/drive/copies' ||
  url === '/drive/protections' ||
  url === '/drive/unprotections' ||
  url.startsWith('/drive/archive-jobs/') ||
  url === '/drive/uploads';

const idOf = async (who: Who) =>
  ((await ok(who, 'GET', '/me')) as { user: { id: string } }).user.id;

describe('drive routes: access', () => {
  it('every route answers 401 without a token', async () => {
    const f = await aliceFixtures();
    for (const [method, url, json] of routes(f)) {
      const { res } = await call(null, method, url, json === undefined ? {} : { json });
      expect([method, url, res.statusCode]).toEqual([method, url, 401]);
    }
  });

  it('every route on an object of Alice answers 404 to Bob (other tenant) and Carol', async () => {
    const f = await aliceFixtures();
    for (const who of [bob, carol]) {
      for (const [method, url, json] of routes(f).filter(([, u]) => targetsAlice(u, f))) {
        const { res, json: body } = await call(who, method, url, {
          ...(json === undefined ? {} : { json }),
          ...(url.endsWith('/content')
            ? {
                payload: Buffer.from('abc'),
                headers: { 'content-type': 'application/octet-stream' },
              }
            : {}),
        });
        expect([who.email, method, url, res.statusCode, body.type]).toEqual([
          who.email,
          method,
          url,
          404,
          '/problems/not-found',
        ]);
      }
    }
  });

  it('every route answers 403 to a disabled account', async () => {
    const f = await aliceFixtures();
    await rootOf(dora);
    await mdb.env.superuser.query(
      `update identity.users set status = 'disabled' where keycloak_sub = $1`,
      [dora.sub],
    );
    for (const [method, url, json] of routes(f)) {
      const { res, json: body } = await call(dora, method, url, json === undefined ? {} : { json });
      expect([method, url, res.statusCode, body.type]).toEqual([
        method,
        url,
        403,
        '/problems/account-disabled',
      ]);
    }
  });
});

describe('drive routes: versions', () => {
  it('lists, downloads and restores a version, with the name of its author', async () => {
    const f = await aliceFixtures();
    const base = `/drive/nodes/${f.file}/versions`;
    const { items } = (await ok(alice, 'GET', base)) as {
      items: { versionId: string | null; authorName: string; sizeBytes: number }[];
    };
    const { user } = (await ok(alice, 'GET', '/me')) as { user: { displayName: string } };
    expect(items).toMatchObject([
      { versionId: null, authorName: user.displayName, sizeBytes: 3 },
      { versionId: f.version, authorName: user.displayName, sizeBytes: 6 },
    ]);
    const { url } = (await ok(alice, 'POST', `${base}/${f.version}/download`)) as { url: string };
    expect((await app.inject({ method: 'GET', url })).body).toBe('ancien');
    expect(await ok(alice, 'POST', `${base}/${f.version}/restore`)).toMatchObject({
      nodeId: f.file,
      sizeBytes: 6,
    });
    const now = (await ok(alice, 'POST', `/drive/nodes/${f.file}/download`)) as { url: string };
    expect((await app.inject({ method: 'GET', url: now.url })).body).toBe('ancien');
  });

  it('answers the same 404 for an unknown version', async () => {
    const f = await aliceFixtures();
    const url = `/drive/nodes/${f.file}/versions/${newId()}`;
    for (const action of ['download', 'restore']) {
      const { res, json } = await call(alice, 'POST', `${url}/${action}`);
      expect([res.statusCode, json.type]).toEqual([404, '/problems/not-found']);
    }
  });
});

describe('drive routes: analysis status (D-90)', () => {
  const INFECTED = ['infected', null, 'Test.Signature'] as const;

  /** Un fichier d'Alice dont le contenu porte ce verdict, posé comme le ferait le gestionnaire d'analyse. */
  async function withVerdict(
    verdict: readonly [string, string | null, string | null] | 'clean' | 'pending',
    who: Who = alice,
  ) {
    const root = await rootOf(who);
    const name = `${newId()}.bin`;
    const up = await uploadVia(who, root, name, Buffer.from('contenu'));
    const nodeId = up.json.nodeId as string;
    const [status, reason, signature] =
      typeof verdict === 'string' ? [verdict, null, null] : verdict;
    const blob = (
      await mdb.env.superuser.query<{ blob_id: string }>(
        `update drive.blobs set scan_status = $2, scan_reason = $3, scan_signature = $4,
                scanned_seq = case when $2 = 'pending' then null else scan_seq end
          where blob_id = (select blob_id from drive.nodes where node_id = $1)
         returning blob_id::text`,
        [nodeId, status, reason, signature],
      )
    ).rows[0]?.blob_id;
    return { nodeId, name, blobId: blob ?? '' };
  }

  const problem = (r: { res: { statusCode: number }; json: Record<string, unknown> }) => [
    r.res.statusCode,
    r.json.type,
    r.json.reason,
  ];

  it('shows the analysis of a file, and nothing for a folder', async () => {
    const root = await rootOf(alice);
    const file = await withVerdict('clean');
    const got = await ok(alice, 'GET', `/drive/nodes/${file.nodeId}`);
    expect(got.scan).toEqual({
      status: 'clean',
      reason: null,
      signature: null,
      released: false,
      mine: true,
    });
    expect((await ok(alice, 'GET', `/drive/nodes/${root}`)).scan).toBeNull();
    const page = (await ok(alice, 'GET', `/drive/nodes/${root}/children?limit=200`)) as {
      items: { nodeId: string; scan: unknown }[];
    };
    expect(page.items.find((n) => n.nodeId === file.nodeId)?.scan).toMatchObject({
      status: 'clean',
    });
  });

  it('says that a document carries macros, and still lets it be downloaded (D-125)', async () => {
    const file = await withVerdict('clean');
    const macros = async () => (await ok(alice, 'GET', `/drive/nodes/${file.nodeId}`)).macros;
    expect(await macros()).toBe(false);
    await mdb.env.superuser.query(`update drive.blobs set macros = true where blob_id = $1`, [
      file.blobId,
    ]);
    expect(await macros()).toBe(true);
    await ok(alice, 'POST', `/drive/nodes/${file.nodeId}/download`);
  });

  it('answers 409 file-infected and file-unscannable (with its reason) when issuing a ticket', async () => {
    const infected = await withVerdict(INFECTED);
    expect(problem(await call(alice, 'POST', `/drive/nodes/${infected.nodeId}/download`))).toEqual([
      409,
      '/problems/file-infected',
      undefined,
    ]);
    const locked = await withVerdict(['unscannable', 'encrypted', null]);
    expect(problem(await call(alice, 'POST', `/drive/nodes/${locked.nodeId}/download`))).toEqual([
      409,
      '/problems/file-unscannable',
      'encrypted',
    ]);
    const body = (await call(alice, 'POST', `/drive/nodes/${locked.nodeId}/download`)).json;
    expect(body).not.toHaveProperty('detail');
    const big = await withVerdict(['unscannable', 'too_large', null]);
    expect((await call(alice, 'POST', `/drive/nodes/${big.nodeId}/download`)).res.statusCode).toBe(
      200,
    );
  });

  it('answers 404 to a ticket issued on a clean content that a rescan then found infected', async () => {
    const file = await withVerdict('clean');
    const { url } = (await ok(alice, 'POST', `/drive/nodes/${file.nodeId}/download`)) as {
      url: string;
    };
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Test.Signature',
              scanned_seq = scan_seq where blob_id = $1`,
      [file.blobId],
    );
    const refused = await app.inject({ method: 'GET', url });
    expect([refused.statusCode, (JSON.parse(refused.body) as { type: string }).type]).toEqual([
      404,
      '/problems/not-found',
    ]);
  });

  it('refuses the infected version of a file, and restores a clean one', async () => {
    const f = await aliceFixtures();
    const [version] = (
      await mdb.env.superuser.query<{ blob_id: string }>(
        'select blob_id::text from drive.versions where version_id = $1',
        [f.version],
      )
    ).rows;
    const base = `/drive/nodes/${f.file}/versions/${f.version}`;
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Test.Signature',
              scanned_seq = scan_seq where blob_id = $1`,
      [version?.blob_id],
    );
    for (const action of ['download', 'restore']) {
      expect(problem(await call(alice, 'POST', `${base}/${action}`))[1]).toBe(
        '/problems/file-infected',
      );
    }
    const list = (await ok(alice, 'GET', `/drive/nodes/${f.file}/versions`)) as {
      items: { versionId: string | null; scan: { status: string } }[];
    };
    expect(list.items.map((v) => v.scan.status)).toEqual(['pending', 'infected']);
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'clean', scan_signature = null where blob_id = $1`,
      [version?.blob_id],
    );
    expect(await ok(alice, 'POST', `${base}/restore`)).toMatchObject({
      sizeBytes: 6,
      scan: { status: 'clean' },
    });
  });

  describe('release', () => {
    it('lets the depositor release an unscannable content, then download it', async () => {
      const file = await withVerdict(['unscannable', 'bomb', null]);
      const url = `/drive/nodes/${file.nodeId}/release`;
      const released = await call(alice, 'POST', url, { json: {} });
      expect(released.res.statusCode).toBe(200);
      expect(released.json).toMatchObject({
        nodeId: file.nodeId,
        scan: { status: 'unscannable', reason: 'bomb', released: true },
      });
      expect(
        (await call(alice, 'POST', `/drive/nodes/${file.nodeId}/download`)).res.statusCode,
      ).toBe(200);
      // Idempotent.
      expect((await call(alice, 'POST', url, { json: {} })).res.statusCode).toBe(200);
    });

    it('accepts a release without any body, as the web app sends it', async () => {
      const file = await withVerdict(['unscannable', 'encrypted', 'Heuristics.Encrypted.Zip']);
      const released = await call(alice, 'POST', `/drive/nodes/${file.nodeId}/release`);
      expect(released.res.statusCode).toBe(200);
      expect(released.json).toMatchObject({ scan: { released: true } });
    });

    it('logs the tenant, user, node and content, never the name of the file', async () => {
      const file = await withVerdict(['unscannable', 'limits', null]);
      logLines.length = 0;
      await ok(alice, 'POST', `/drive/nodes/${file.nodeId}/release`, {});
      const line = logLines
        .map((l) => JSON.parse(l) as Record<string, unknown>)
        .find((l) => l.msg === 'contenu libéré');
      expect(line).toMatchObject({
        tenantId: alice.tenant,
        nodeId: file.nodeId,
        blobId: file.blobId,
      });
      expect(typeof line?.userId).toBe('string');
      expect(logLines.join('\n')).not.toContain(file.name);
    });

    it('answers 409 not-releasable for an infected, a clean and a pending content', async () => {
      for (const verdict of [INFECTED, 'clean', 'pending'] as const) {
        const file = await withVerdict(verdict);
        expect(
          problem(await call(alice, 'POST', `/drive/nodes/${file.nodeId}/release`, { json: {} })),
        ).toEqual([409, '/problems/not-releasable', undefined]);
      }
    });

    /** Donne à `who` ce rôle sur un fichier que le partage refuserait : son analyse ne l'a pas dit sain. */
    async function share(nodeId: string, who: Who, relation: 'viewer' | 'editor') {
      const { user } = (await ok(who, 'GET', '/me')) as { user: { id: string } };
      await modules.authz?.writeRelations(parseTenantId(who.tenant), [
        {
          object: { type: 'drive_node', id: nodeId },
          relation,
          subject: { type: 'user', id: user.id },
        },
      ]);
    }

    it('leaves the release to the depositor: someone who can only read or edit gets a 404', async () => {
      for (const relation of ['viewer', 'editor'] as const) {
        const file = await withVerdict(['unscannable', 'encrypted', null]);
        await share(file.nodeId, carol, relation);
        expect((await call(carol, 'GET', `/drive/nodes/${file.nodeId}`)).res.statusCode).toBe(200);
        const refused = await call(carol, 'POST', `/drive/nodes/${file.nodeId}/release`);
        expect(problem(refused)).toEqual([404, '/problems/not-found', undefined]);
        expect((await ok(alice, 'GET', `/drive/nodes/${file.nodeId}`)).scan).toMatchObject({
          released: false,
        });
      }
    });

    it('gives an infected file released by the administration to its depositor only, and alone', async () => {
      const file = await withVerdict(INFECTED);
      await share(file.nodeId, carol, 'viewer');
      const download = (who: Who) => call(who, 'POST', `/drive/nodes/${file.nodeId}/download`);
      expect(problem(await download(alice))[1]).toBe('/problems/file-infected');

      const admin = createDriveScanAdmin({ db: mdb.open('drive') });
      expect(await admin.release(parseTenantId(alice.tenant), file.blobId)).toBe('released');
      // Toujours annoncé infecté : l'appli avertit avant de le télécharger.
      expect((await ok(alice, 'GET', `/drive/nodes/${file.nodeId}`)).scan).toMatchObject({
        status: 'infected',
        released: true,
        mine: true,
      });
      const issued = await download(alice);
      expect(issued.res.statusCode).toBe(200);
      const content = await app.inject({ url: issued.json.url as string });
      expect([content.statusCode, content.body]).toEqual([200, 'contenu']);
      expect(problem(await download(carol))).toEqual([409, '/problems/file-infected', undefined]);
      const archive = await ok(alice, 'POST', '/drive/archives', { nodeIds: [file.nodeId] });
      expect(archive).toMatchObject({ url: null, skippedCount: 1 });
    });

    it('answers the 404 of an unknown id for another file, version or user', async () => {
      const file = await withVerdict(['unscannable', 'encrypted', null]);
      const other = await withVerdict(['unscannable', 'encrypted', null]);
      const unknown = await call(alice, 'POST', `/drive/nodes/${newId()}/release`, { json: {} });
      expect(problem(unknown)).toEqual([404, '/problems/not-found', undefined]);
      for (const who of [bob, carol]) {
        const r = await call(who, 'POST', `/drive/nodes/${file.nodeId}/release`, { json: {} });
        expect(problem(r)).toEqual(problem(unknown));
      }
      const foreign = await call(alice, 'POST', `/drive/nodes/${file.nodeId}/release`, {
        json: { versionId: newId() },
      });
      expect(problem(foreign)).toEqual(problem(unknown));
      expect(
        (await call(alice, 'POST', `/drive/nodes/${other.nodeId}/release`, { json: { extra: 1 } }))
          .res.statusCode,
      ).toBe(400);
    });
  });
});

describe('drive routes: sharing (D-122)', () => {
  const person = async (who: Who) => ({ type: 'user', id: await idOf(who) });
  const read = (blobOf: string) =>
    mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'clean', scanned_seq = scan_seq, read_through = true
        where blob_id = (select blob_id from drive.nodes where node_id = $1)`,
      [blobOf],
    );

  it('shares a folder, says who has access, and takes it back', async () => {
    const f = await aliceFixtures();
    await read(f.file);
    const url = `/drive/nodes/${f.folder}/shares`;
    const subject = await person(carol);
    const given = await call(alice, 'PUT', url, { json: { subject, permission: 'viewer' } });
    expect([given.res.statusCode, given.res.body]).toEqual([204, '']);
    expect(await ok(alice, 'GET', url)).toEqual({
      items: [
        {
          subject: { ...subject, name: carol.email, email: carol.email },
          permission: 'viewer',
          from: null,
        },
      ],
    });
    expect((await ok(alice, 'GET', `/drive/nodes/${f.folder}`)).shared).toBe(true);
    const inherited = (await ok(alice, 'GET', `/drive/nodes/${f.file}/shares`)) as {
      items: { from: { nodeId: string } }[];
    };
    expect(inherited.items.map((s) => s.from.nodeId)).toEqual([f.folder]);

    // Chez Carol : le dossier, son propriétaire, et rien de ce qui est au-dessus.
    const seen = await ok(carol, 'GET', `/drive/nodes/${f.file}`);
    expect(seen).toMatchObject({
      access: 'viewer',
      shared: false,
      owner: { id: await idOf(alice), name: alice.email },
      path: [{ nodeId: f.folder }],
    });
    expect(JSON.stringify(seen)).not.toContain(f.root);
    const shared = (await ok(carol, 'GET', '/drive/shared?limit=200')) as {
      items: { nodeId: string; owner: { name: string }; parentId: string | null }[];
    };
    expect(shared.items.find((n) => n.nodeId === f.folder)).toMatchObject({
      parentId: null,
      owner: { name: alice.email },
    });
    const { url: link } = (await ok(carol, 'POST', `/drive/nodes/${f.file}/download`)) as {
      url: string;
    };
    expect((await app.inject({ url: link })).body).toBe('abc');

    // Lire ne permet ni d'écrire, ni de partager, ni de savoir avec qui.
    for (const [method, target, json] of [
      ['GET', url],
      ['PUT', url, { subject: await person(alice), permission: 'editor' }],
      ['DELETE', `${url}/user/${subject.id}`],
      ['PATCH', `/drive/nodes/${f.file}`, { name: 'x.txt' }],
      ['DELETE', `/drive/nodes/${f.file}`],
      ['GET', `/drive/nodes/${f.file}/versions`],
    ] as Route[]) {
      const refused = await call(carol, method, target, json === undefined ? {} : { json });
      expect([method, target, refused.res.statusCode]).toEqual([method, target, 404]);
    }

    const removed = await call(alice, 'DELETE', `${url}/user/${subject.id}`);
    expect(removed.res.statusCode).toBe(204);
    expect((await call(carol, 'GET', `/drive/nodes/${f.file}`)).res.statusCode).toBe(404);
    expect(await ok(alice, 'GET', url)).toEqual({ items: [] });
  });

  it('names who trashed an element to its owner', async () => {
    const f = await aliceFixtures();
    const subject = await person(carol);
    await ok(alice, 'PUT', `/drive/nodes/${f.folder}/shares`, { subject, permission: 'editor' });
    await ok(carol, 'DELETE', `/drive/nodes/${f.file}`);
    const { items } = (await ok(alice, 'GET', '/drive/trash?limit=200')) as {
      items: { nodeId: string; owner: unknown; trashedBy: unknown }[];
    };
    expect(items.find((n) => n.nodeId === f.file)).toMatchObject({
      owner: null,
      trashedBy: { id: subject.id, name: carol.email },
    });
  });

  it('refuses a member of another space, an unknown one, and a file not read yet', async () => {
    const f = await aliceFixtures();
    const url = `/drive/nodes/${f.folder}/shares`;
    for (const id of [await idOf(bob), newId(), await idOf(alice)]) {
      const r = await call(alice, 'PUT', url, {
        json: { subject: { type: 'user', id }, permission: 'viewer' },
      });
      expect([r.res.statusCode, r.json.type]).toEqual([422, '/problems/unknown-member']);
    }
    const pending = await call(alice, 'PUT', `/drive/nodes/${f.file}/shares`, {
      json: { subject: await person(carol), permission: 'viewer' },
    });
    expect([pending.res.statusCode, pending.json.type]).toEqual([409, '/problems/scan-pending']);
    for (const json of [
      { subject: { type: 'user', id: 'x' }, permission: 'viewer' },
      { subject: await person(carol), permission: 'owner' },
      { subject: await person(carol), permission: 'viewer', extra: 1 },
    ]) {
      expect((await call(alice, 'PUT', url, { json })).res.statusCode).toBe(400);
    }
  });

  it('writes each change to the log, with identifiers only', async () => {
    const f = await aliceFixtures();
    const subject = await person(carol);
    logLines.length = 0;
    await ok(alice, 'PUT', `/drive/nodes/${f.folder}/shares`, { subject, permission: 'editor' });
    await ok(alice, 'DELETE', `/drive/nodes/${f.folder}/shares/user/${subject.id}`);
    const lines = logLines
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === 'partage modifié');
    const same = {
      tenantId: alice.tenant,
      userId: await idOf(alice),
      nodeId: f.folder,
      subjectType: 'user',
      subjectId: subject.id,
    };
    expect(lines).toMatchObject([
      { ...same, permission: 'editor' },
      { ...same, permission: null },
    ]);
    expect(JSON.stringify(lines)).not.toContain(carol.email);
  });

  it('finds the members of one’s own space, never oneself nor another space', async () => {
    await Promise.all([alice, carol, bob].map(idOf));
    const names = async (who: Who, q: string) =>
      (
        (await ok(who, 'GET', `/members?q=${encodeURIComponent(q)}`)) as {
          items: { type: string; name: string }[];
        }
      ).items.map((m) => m.name);
    expect(await names(alice, 'CAROL')).toEqual([carol.email]);
    expect(await names(alice, 'alice')).toEqual([]);
    expect(await names(alice, 'bob')).toEqual([]);
    expect(await names(bob, '')).toEqual([]);
    expect((await call(alice, 'GET', '/members')).res.statusCode).toBe(200);
    expect((await call(alice, 'GET', '/members?type=user')).res.statusCode).toBe(200);
    expect((await call(alice, 'GET', '/members?type=robot')).res.statusCode).toBe(400);
    expect((await call(alice, 'GET', `/members?q=${'a'.repeat(101)}`)).res.statusCode).toBe(400);
    expect((await call(alice, 'GET', '/members?q=%00')).res.statusCode).toBe(400);
  });
});

describe('drive routes: problems', () => {
  it('maps each refusal to its RFC 9457 type', async () => {
    const root = await rootOf(alice);
    const box = (
      await ok(alice, 'POST', '/drive/folders', { parentId: root, name: `p-${newId()}` })
    ).nodeId as string;
    const expectProblem = async (
      p: Promise<{ res: { statusCode: number }; json: { type?: string } }>,
      status: number,
      type: string,
    ) => {
      const { res, json } = await p;
      expect([res.statusCode, json.type]).toEqual([status, `/problems/${type}`]);
    };
    await expectProblem(
      call(alice, 'POST', '/drive/folders', { json: { parentId: box, name: 'CON' } }),
      400,
      'invalid-name',
    );
    await ok(alice, 'POST', '/drive/folders', { parentId: box, name: 'Double' });
    await expectProblem(
      call(alice, 'POST', '/drive/folders', { json: { parentId: box, name: 'double' } }),
      409,
      'name-taken',
    );
    const x = (await ok(alice, 'POST', '/drive/folders', { parentId: box, name: 'X' }))
      .nodeId as string;
    const y = (await ok(alice, 'POST', '/drive/folders', { parentId: x, name: 'Y' }))
      .nodeId as string;
    await expectProblem(
      call(alice, 'PATCH', `/drive/nodes/${x}`, { json: { parentId: y } }),
      409,
      'move-cycle',
    );
    const deep = Array.from({ length: 70 }, (_, i) => `d${String(i)}`).join('/');
    await expectProblem(
      call(alice, 'POST', '/drive/folders/ensure', { json: { parentId: box, paths: [deep] } }),
      409,
      'depth-limit',
    );
    await expectProblem(
      call(alice, 'POST', '/drive/uploads', {
        json: { parentId: box, name: 'gros.bin', sizeBytes: 2 ** 20 + 1 },
      }),
      413,
      'file-too-large',
    );
    const { uploadId } = (await ok(alice, 'POST', '/drive/uploads', {
      parentId: box,
      name: 'menteur.bin',
      sizeBytes: 10,
    })) as { uploadId: string };
    await expectProblem(
      call(alice, 'PUT', `/drive/uploads/${uploadId}/content`, {
        payload: Buffer.alloc(9),
        headers: { 'content-type': 'application/octet-stream' },
      }),
      400,
      'upload-size-mismatch',
    );
  });

  it('answers 507 quota-exceeded when the tenant is full', async () => {
    const tenancy = modules.tenancy;
    if (tenancy === undefined) throw new Error('tenancy absent');
    const small = (await tenancy.createTenant({ kind: 'personal', name: 'Petit', planId: 'free' }))
      .tenantId;
    await tenancy.setEntitlementOverrides(parseTenantId(small), { storageGb: 0 });
    const eve: Who = { sub: newId(), tenant: small, email: 'eve@perso.test' };
    const root = await rootOf(eve);
    const { res, json } = await call(eve, 'POST', '/drive/uploads', {
      json: { parentId: root, name: 'a.bin', sizeBytes: 1 },
    });
    expect([res.statusCode, json.type]).toEqual([507, '/problems/quota-exceeded']);
  });

  it('answers 429 past the daily volume and 507 past the number of items (D-119)', async () => {
    const tenancy = modules.tenancy;
    if (tenancy === undefined) throw new Error('tenancy absent');
    const small = (await tenancy.createTenant({ kind: 'personal', name: 'Borné', planId: 'free' }))
      .tenantId;
    const dan: Who = { sub: newId(), tenant: small, email: 'dan@perso.test' };
    const root = await rootOf(dan);
    for (const [limits, path, body, expected] of [
      [
        { uploadGbPerDay: 0 },
        '/drive/uploads',
        { parentId: root, name: 'a.bin', sizeBytes: 1 },
        [429, '/problems/daily-upload-limit'],
      ],
      [
        { maxNodes: 0 },
        '/drive/folders',
        { parentId: root, name: 'a' },
        [507, '/problems/too-many-items'],
      ],
    ] as const) {
      await tenancy.setEntitlementOverrides(parseTenantId(small), limits);
      const { res, json } = await call(dan, 'POST', path, { json: body });
      expect([res.statusCode, json.type]).toEqual(expected);
    }
  });

  it('accepts octet-stream only on the content route, and requires Content-Length there', async () => {
    const root = await rootOf(alice);
    const { res } = await call(alice, 'POST', '/drive/folders', {
      payload: Buffer.from('{}'),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(res.statusCode).toBe(415);
    const { uploadId } = (await ok(alice, 'POST', '/drive/uploads', {
      parentId: root,
      name: `sans-longueur-${newId()}.bin`,
      sizeBytes: 3,
    })) as { uploadId: string };
    const chunked = await app.inject({
      method: 'PUT',
      url: `/api/v1/drive/uploads/${uploadId}/content`,
      headers: {
        authorization: `Bearer ${await token(alice)}`,
        'content-type': 'application/octet-stream',
      },
      // Un flux n'a pas de longueur connue : inject n'ajoute pas de Content-Length.
      payload: Readable.from([Buffer.from('abc')]),
    });
    expect(chunked.statusCode).toBe(411);
  });

  it('lets long uploads run: no request timeout on the server', () => {
    expect(app.server.requestTimeout).toBe(0);
  });
});

describe('drive routes: round trip', () => {
  it('uploads, then downloads without a token, byte for byte, and keeps the ticket out of the logs', async () => {
    const root = await rootOf(alice);
    const bytes = randomBytes(100_000);
    const name = `rapport ${newId()}.pdf`;
    const up = await uploadVia(alice, root, name, bytes);
    expect(up.res.statusCode).toBe(201);
    const issued = (await ok(
      alice,
      'POST',
      `/drive/nodes/${up.json.nodeId as string}/download`,
    )) as {
      url: string;
    };
    const ticket = issued.url.split('/').at(-1) ?? '';
    logLines.length = 0;
    const res = await app.inject({ url: issued.url });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-security-policy']).toBe(
      "sandbox; default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(createHash('sha256').update(res.rawPayload).digest('hex')).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
    const partial = await app.inject({ url: issued.url, headers: { range: 'bytes=0-9' } });
    expect(partial.statusCode).toBe(206);
    // Pas de HEAD automatique : Fastify lirait tout l'objet S3 pour le jeter.
    const head = await app.inject({ method: 'HEAD', url: issued.url });
    expect(head.statusCode).toBe(404);
    const missing = await app.inject({ url: `/api/v1/drive/downloads/${A}.${'A'.repeat(43)}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['x-content-type-options']).toBe('nosniff');
    expect(missing.headers['referrer-policy']).toBe('no-referrer');
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(ticket);
    expect(logLines.join('\n')).not.toContain('A'.repeat(43));
  });

  it('downloads several items as one archive, without a token, and keeps the ticket out of the logs', async () => {
    const f = await aliceFixtures();
    const issued = (await ok(alice, 'POST', '/drive/archives', { nodeIds: [f.folder] })) as {
      url: string;
      skipped: unknown[];
      skippedCount: number;
    };
    expect([issued.skipped, issued.skippedCount]).toEqual([[], 0]);
    const ticket = issued.url.split('/').at(-1) ?? '';
    logLines.length = 0;
    const res = await app.inject({ url: issued.url, headers: { range: 'bytes=0-1' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="f-.*\.zip"/);
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['content-length']).toBeUndefined();
    expect(res.rawPayload.subarray(0, 4).toString('latin1')).toBe('PK\u0003\u0004');
    expect(res.rawPayload.includes('a.txt')).toBe(true);
    expect((await app.inject({ method: 'HEAD', url: issued.url })).statusCode).toBe(404);
    // Heure du premier élément, au format MS-DOS : celle du fuseau demandé.
    const hourIn = async (timeZone: string) => {
      const zip = await app.inject({
        url: `${issued.url}?timeZone=${encodeURIComponent(timeZone)}`,
      });
      return zip.rawPayload.readUInt16LE(10) >> 11;
    };
    expect(((await hourIn('Asia/Tokyo')) - (await hourIn('Mars/Olympus')) + 24) % 24).toBe(9);
    const missing = await app.inject({ url: `/api/v1/drive/archives/${A}.${'A'.repeat(43)}` });
    expect([missing.statusCode, missing.headers['x-content-type-options']]).toEqual([
      404,
      'nosniff',
    ]);
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(ticket);
    expect(logLines.join('\n')).not.toContain('A'.repeat(43));
  });

  it('refuses an archive that is empty or too large', async () => {
    const f = await aliceFixtures();
    const empty = await call(alice, 'POST', '/drive/archives', { json: { nodeIds: [] } });
    expect(empty.res.statusCode).toBe(400);
    await mdb.env.superuser.query('update drive.nodes set size_bytes = $2 where node_id = $1', [
      f.file,
      21 * 2 ** 30,
    ]);
    const { res, json } = await call(alice, 'POST', '/drive/archives', {
      json: { nodeIds: [f.folder] },
    });
    expect([res.statusCode, json.type]).toEqual([413, '/problems/archive-too-large']);
  });

  it('describes the drive routes in OpenAPI', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' });
    const doc = JSON.parse(res.body) as { paths: Record<string, unknown> };
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/drive/root',
        '/api/v1/drive/nodes/{nodeId}',
        '/api/v1/drive/search',
        '/api/v1/drive/recent',
        '/api/v1/drive/favorites',
        '/api/v1/drive/nodes/{nodeId}/favorite',
        '/api/v1/drive/uploads/{uploadId}/content',
        '/api/v1/drive/downloads/{ticket}',
        '/api/v1/drive/archives',
        '/api/v1/drive/archives/{ticket}',
        '/api/v1/drive/extractions',
        '/api/v1/drive/compressions',
        '/api/v1/drive/copies',
        '/api/v1/drive/protections',
        '/api/v1/drive/unprotections',
        '/api/v1/drive/archive-jobs',
        '/api/v1/drive/archive-jobs/{jobId}',
        '/api/v1/drive/archive-jobs/{jobId}/cancellation',
      ]),
    );
  });
});

describe('drive routes: archives kept in the drive (D-113, D-114)', () => {
  const setStatus = (nodeId: string, status: string, reason: string | null) =>
    mdb.env.superuser.query(
      `update drive.blobs set scan_status = $2, scan_reason = $3
        where blob_id = (select blob_id from drive.nodes where node_id = $1)`,
      [nodeId, status, reason],
    );

  interface Job {
    jobId: string;
    state: string;
    name: string;
    resultId: string | null;
  }
  const finished = async (who: Who, jobId: string) => {
    let job: Job | undefined;
    await vi.waitFor(
      async () => {
        const { items } = (await ok(who, 'GET', '/drive/archive-jobs')) as { items: Job[] };
        job = items.find((j) => j.jobId === jobId);
        expect(job?.state).toMatch(/done|failed|cancelled/);
      },
      // Espacé : trop de lectures atteindraient la limite de débit sur une machine chargée.
      { timeout: 60_000, interval: 300 },
    );
    return job;
  };

  it('copies an element to the root of the person (D-124)', async () => {
    const who: Who = { sub: newId(), tenant: A, email: `${newId()}@acme.test` };
    const root = await rootOf(who);
    const folder = await ok(who, 'POST', '/drive/folders', { parentId: root, name: 'Projet' });
    const started = await call(who, 'POST', '/drive/copies', { json: { nodeId: folder.nodeId } });
    expect([started.res.statusCode, started.json]).toMatchObject([
      202,
      { kind: 'copy', name: 'Projet', parentId: root },
    ]);
    expect(await finished(who, started.json.jobId as string)).toMatchObject({
      state: 'done',
      name: 'Projet (2)',
    });
  });

  it('protects a file with a password that no answer and no log ever shows, then extracts it', async () => {
    const who: Who = { sub: newId(), tenant: A, email: `${newId()}@acme.test` };
    const root = await rootOf(who);
    const file = await uploadVia(who, root, 'note.txt', Buffer.from('abc'));
    await setStatus(file.json.nodeId as string, 'clean', null);
    const password = 'phrase-secrete-introuvable';
    logLines.length = 0;
    const started = await call(who, 'POST', '/drive/compressions', {
      json: { nodeIds: [file.json.nodeId], password, timeZone: 'Europe/Paris' },
    });
    expect([started.res.statusCode, started.json]).toMatchObject([
      202,
      { kind: 'compress', name: 'note.txt.zip', parentId: root },
    ]);
    const job = await finished(who, started.json.jobId as string);
    expect(job).toMatchObject({ state: 'done', name: 'note.txt.zip' });

    await setStatus(job?.resultId ?? '', 'unscannable', 'encrypted');
    const wrong = await ok(who, 'POST', '/drive/extractions', { nodeId: job?.resultId });
    expect(await finished(who, wrong.jobId as string)).toMatchObject({
      state: 'failed',
      error: 'password-required',
    });
    const right = await ok(who, 'POST', '/drive/extractions', { nodeId: job?.resultId, password });
    expect(await finished(who, right.jobId as string)).toMatchObject({
      state: 'done',
      // Le nom « note.txt » est celui de l'original.
      name: 'note.txt (2)',
    });
    const url = `/drive/archive-jobs/${right.jobId as string}`;
    expect(await ok(who, 'POST', `${url}/cancellation`)).toMatchObject({ state: 'done' });
    expect((await call(who, 'DELETE', url)).res.statusCode).toBe(204);
    expect((await call(who, 'GET', '/drive/archive-jobs')).res.body).not.toContain(password);
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(password);
  });

  it('puts a password inside a document, and never logs it (D-115)', async () => {
    const who: Who = { sub: newId(), tenant: A, email: `${newId()}@acme.test` };
    const root = await rootOf(who);
    const bytes = await readFile(
      new URL('../../../modules/drive/src/office/templates/blank.docx', import.meta.url),
    );
    const { json } = await uploadVia(who, root, 'a.docx', bytes);
    const text = await uploadVia(who, root, 'a.txt', Buffer.from('abc'));
    for (const id of [json.nodeId, text.json.nodeId]) await setStatus(id as string, 'clean', null);
    const password = 'phrase-secrete-introuvable';
    const name = 'a (protégé).docx';
    logLines.length = 0;
    const input = { nodeId: json.nodeId, name, password, trashOriginal: true };
    const started = await call(who, 'POST', '/drive/protections', { json: input });
    expect([started.res.statusCode, started.json]).toMatchObject([202, { kind: 'protect', name }]);
    const job = await finished(who, started.json.jobId as string);
    expect(job).toMatchObject({ state: 'done', originalsTrashed: true });
    await setStatus(job?.resultId ?? '', 'clean', null);
    const back = await ok(who, 'POST', '/drive/unprotections', {
      nodeId: job?.resultId,
      name: 'a.docx',
      password: `${password}!`,
    });
    expect(await finished(who, back.jobId as string)).toMatchObject({ error: 'wrong-password' });

    const refused = await call(who, 'POST', '/drive/protections', {
      json: { nodeId: text.json.nodeId, name: 'b.txt', password },
    });
    expect([refused.res.statusCode, refused.json]).toMatchObject([
      422,
      { type: '/problems/not-protectable' },
    ]);
    const long = await call(who, 'POST', '/drive/protections', {
      json: { ...input, password: 'é'.repeat(64) },
    });
    expect(long.res.statusCode).toBe(400);
    expect(long.res.body).not.toContain('éé');
    expect(logLines.join('\n')).not.toContain(password);
  });

  it('refuses a short password without repeating it', async () => {
    const f = await aliceFixtures();
    const { res } = await call(alice, 'POST', '/drive/compressions', {
      json: { nodeIds: [f.file], password: 'trop-court1' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('trop-court1');
  });
});

describe('drive routes: browse (D-102)', () => {
  it('sorts, filters, searches and marks favorites, and keeps the searched text out of logs', async () => {
    const who: Who = { sub: newId(), tenant: A, email: `${newId()}@acme.test` };
    const root = await rootOf(who);
    await uploadVia(who, root, 'grand.pdf', Buffer.alloc(9));
    const small = await uploadVia(who, root, 'petit Zyxwvut.pdf', Buffer.alloc(1));
    await uploadVia(who, root, 'note.txt', Buffer.alloc(5));
    const names = async (url: string) =>
      ((await ok(who, 'GET', url)).items as { name: string }[]).map((n) => n.name);
    const children = `/drive/nodes/${root}/children`;
    expect(await names(`${children}?sort=size&order=desc`)).toEqual([
      ...['grand.pdf', 'note.txt', 'petit Zyxwvut.pdf'],
    ]);
    expect(await names(`${children}?type=text`)).toEqual(['note.txt']);

    logLines.length = 0;
    const file = `/drive/nodes/${small.json.nodeId as string}/favorite`;
    expect((await call(who, 'PUT', file)).res.statusCode).toBe(204);
    const [hit] = (await ok(who, 'GET', '/drive/search?q=zyxwvut%20petit&type=pdf')).items as [
      Record<string, unknown>,
    ];
    expect(hit).toMatchObject({ type: 'pdf', favorite: true, path: [{ nodeId: root, name: '' }] });
    const refused = await call(who, 'GET', '/drive/search?q=zyxwvut%00');
    expect([refused.res.statusCode, refused.json.type]).toEqual([400, '/problems/bad-request']);
    expect(refused.res.body.toLowerCase()).not.toContain('zyxwvut');
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n').toLowerCase()).not.toContain('zyxwvut');

    expect(await names('/drive/favorites')).toEqual(['petit Zyxwvut.pdf']);
    expect((await call(who, 'DELETE', file)).res.statusCode).toBe(204);
    expect(await names('/drive/favorites')).toEqual([]);
    expect(await names('/drive/recent?limit=1')).toEqual(['note.txt']);
    for (const bad of ['?sort=owner', '?type=exe', '?q=a']) {
      expect((await call(who, 'GET', `${children}${bad}`)).res.statusCode).toBe(400);
    }
  });
});

describe('drive routes: search filters (D-130)', () => {
  it('filters without a word, and finds what is shared for as long as it is', async () => {
    const fresh = (tenant = A): Who => ({ sub: newId(), tenant, email: `${newId()}@acme.test` });
    const [owner, guest] = [fresh(), fresh()];
    const [root, own] = [await rootOf(owner), await rootOf(guest)];
    const folder = (await ok(owner, 'POST', '/drive/folders', { parentId: root, name: 'Commun' }))
      .nodeId as string;
    await uploadVia(owner, root, 'secret.pdf', Buffer.alloc(3));
    await uploadVia(owner, folder, 'commun.pdf', Buffer.alloc(3));
    await uploadVia(guest, own, 'perso.pdf', Buffer.alloc(3));
    const subject = { type: 'user', id: await idOf(guest) };
    const names = async (who: Who, query: string) =>
      ((await ok(who, 'GET', `/drive/search?${query}`)).items as { name: string }[]).map(
        (n) => n.name,
      );
    expect(await names(guest, 'type=pdf')).toEqual(['perso.pdf']);

    const shares = `/drive/nodes/${folder}/shares`;
    expect(
      (await call(owner, 'PUT', shares, { json: { subject, permission: 'viewer' } })).res
        .statusCode,
    ).toBe(204);
    expect(await names(guest, 'type=pdf')).toEqual(['commun.pdf', 'perso.pdf']);
    expect(await names(guest, 'type=pdf&owner=others')).toEqual(['commun.pdf']);
    expect(await names(guest, 'type=pdf&owner=me')).toEqual(['perso.pdf']);
    expect(await names(guest, `within=${folder}`)).toEqual(['commun.pdf']);
    expect(await names(guest, 'type=folder')).toEqual(['Commun']);
    const later = encodeURIComponent(new Date(Date.now() + 60_000).toISOString());
    expect(await names(guest, `since=${later}`)).toEqual([]);
    expect(await names(guest, `before=${later}`)).toHaveLength(3);
    // Un dossier fermé et un dossier d'une autre organisation se ressemblent : introuvables.
    for (const [who, id] of [
      [guest, root],
      [fresh(B), folder],
    ] as const) {
      const refused = await call(who, 'GET', `/drive/search?within=${id}`);
      expect(refused.res.statusCode).toBe(404);
    }

    expect((await call(owner, 'DELETE', `${shares}/user/${subject.id}`)).res.statusCode).toBe(204);
    expect(await names(guest, 'type=pdf')).toEqual(['perso.pdf']);
    for (const bad of ['', 'since=hier', 'since=0000-01-01T00:00:00Z', 'owner=x', 'type=exe']) {
      expect((await call(guest, 'GET', `/drive/search?${bad}`)).res.statusCode, bad).toBe(400);
    }
  });
});

describe('drive routes: text files (D-129)', () => {
  const format = { bom: false, lineEnding: 'lf' };

  /** Un texte d'Alice, que Carol peut modifier et Dora lire : des comptes neufs, d'autres tests en désactivent. */
  async function shared() {
    const fresh = (): Who => ({ sub: newId(), tenant: A, email: `${newId()}@acme.test` });
    const [carol, dora] = [fresh(), fresh()];
    const parent = await rootOf(alice);
    const made = await ok(alice, 'POST', `/drive/nodes/${parent}/documents`, {
      ...{ kind: 'markdown', name: `n-${newId()}` },
    });
    const nodeId = made.nodeId as string;
    // Le partage attend le verdict de l'analyse, que rien ne rend ici.
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'clean', scanned_seq = scan_seq, read_through = true
        where blob_id = (select blob_id from drive.nodes where node_id = $1)`,
      [nodeId],
    );
    for (const [who, permission] of [
      [carol, 'editor'],
      [dora, 'viewer'],
    ] as const) {
      const { user } = (await ok(who, 'GET', '/me')) as { user: { id: string } };
      const subject = { type: 'user', id: user.id };
      await ok(alice, 'PUT', `/drive/nodes/${nodeId}/shares`, { subject, permission });
    }
    return { carol, dora, nodeId, name: made.name as string, url: `/drive/nodes/${nodeId}/text` };
  }

  it('creates, reads, writes and closes a text, without an Office editor', async () => {
    const { url, name, nodeId, carol, dora } = await shared();
    expect(name).toMatch(/\.md$/);
    const read = await ok(alice, 'GET', url);
    expect(read).toEqual({
      ...{ name, text: '', format, convertedFrom: null, mixedLineEndings: false, damaged: false },
      ...{ contentId: read.contentId, canWrite: true, heldBy: null },
    });
    const { session, contentId } = await ok(alice, 'POST', `${url}/session`, {});
    expect(contentId).toBe(read.contentId);
    const text = '# Été\n';
    const saved = await ok(alice, 'PUT', url, { session, contentId, text, format });
    expect(await ok(alice, 'PUT', `${url}/session`, { session })).toEqual({
      contentId: saved.contentId,
    });
    expect(await ok(carol, 'GET', url)).toMatchObject({ text, canWrite: true });
    // Pas encore analysé : qui ne peut que lire attend.
    expect((await call(dora, 'GET', url)).json.type).toBe('/problems/scan-pending');
    const { res } = await call(alice, 'POST', `${url}/session/end`, { json: { session } });
    expect(res.statusCode).toBe(204);
    expect((await ok(alice, 'GET', url)).heldBy).toBeNull();
    const versions = (await ok(alice, 'GET', `/drive/nodes/${nodeId}/versions`)).items as unknown[];
    expect(versions).toHaveLength(2);
    expect(logLines.some((line) => line.includes(session as string))).toBe(false);
  });

  it('names who is writing, and says when it is oneself elsewhere', async () => {
    const { url, carol } = await shared();
    const { session } = await ok(carol, 'POST', `${url}/session`, {});
    const names = await ok(carol, 'GET', '/me');
    const { displayName } = names.user as { displayName: string };
    expect((await ok(alice, 'GET', url)).heldBy).toEqual({ me: false, name: displayName });
    expect((await ok(carol, 'GET', url)).heldBy).toEqual({ me: true, name: displayName });
    const refused = await call(alice, 'POST', `${url}/session`, { json: { take: true } });
    expect(refused.res.statusCode).toBe(409);
    expect(refused.json).toMatchObject({ type: '/problems/text-in-use', holder: displayName });
    const mine = await call(carol, 'POST', `${url}/session`, { json: {} });
    expect(mine.res.statusCode).toBe(409);
    expect(mine.json.type).toBe('/problems/text-open-elsewhere');
    await ok(carol, 'POST', `${url}/session`, { take: true });
    const old = await call(carol, 'PUT', `${url}/session`, { json: { session } });
    expect(old.json.type).toBe('/problems/text-open-elsewhere');
  });

  it('refuses the session of someone else, a changed content and a reader', async () => {
    const { url, carol, dora } = await shared();
    const { session, contentId } = await ok(alice, 'POST', `${url}/session`, {});
    const body = { session, contentId, text: 'a', format };
    expect((await call(carol, 'PUT', url, { json: body })).res.statusCode).toBe(404);
    expect((await call(dora, 'POST', `${url}/session`, { json: {} })).res.statusCode).toBe(404);
    // Finir ne dit jamais rien, et ne finit que la sienne.
    for (const who of [carol, bob, dora]) {
      const { res } = await call(who, 'POST', `${url}/session/end`, { json: { session } });
      expect(res.statusCode).toBe(204);
    }
    const saved = await ok(alice, 'PUT', url, body);
    const changed = await call(alice, 'PUT', url, { json: body });
    expect(changed.res.statusCode).toBe(409);
    expect(changed.json).toMatchObject({
      ...{ type: '/problems/text-changed', written: saved.contentId },
    });
  });

  it('reads a request of 2 MiB made of line ends, and refuses a text too large', async () => {
    const { url } = await shared();
    const { session, contentId } = await ok(alice, 'POST', `${url}/session`, {});
    // Les droits de ce déploiement limitent un fichier à 1 Mio : c'est ce refus-là qui répond.
    const large = { session, contentId, text: '\n'.repeat(2 ** 21), format };
    const refused = await call(alice, 'PUT', url, { json: large });
    expect(refused.res.statusCode).toBe(413);
    expect(refused.json.type).toBe('/problems/file-too-large');
    const over = await call(alice, 'PUT', url, {
      json: { ...large, text: 'a'.repeat(2 ** 21 + 1) },
    });
    expect(over.res.statusCode).toBe(413);
    const binary = await call(alice, 'PUT', url, { json: { ...large, text: '\0' } });
    expect(binary.res.statusCode).toBe(422);
    expect(binary.json.type).toBe('/problems/not-editable');
  });
});

describe('readiness', () => {
  it('turns 503 when the bucket is gone', async () => {
    const lonely = createS3BlobStorage({
      endpoint: s3.endpoint,
      region: s3.region,
      bucket: 'absent',
      accessKeyId: s3.accessKeyId,
      secretAccessKey: s3.secretAccessKey,
    });
    const other = await buildCoreApp({
      modules: composeModules(['tenancy', 'identity', 'authz', 'drive'], (m) => mdb.open(m), {
        storage: lonely,
        maxUploadBytes: 2 ** 20,
      }),
      verifier,
      logger,
    });
    try {
      expect((await app.inject({ url: '/health/ready' })).statusCode).toBe(200);
      expect((await other.inject({ url: '/health/ready' })).statusCode).toBe(503);
    } finally {
      await other.close();
      lonely.close();
    }
  });
});

describe('drive routes: limits (D-51)', () => {
  let limited: FastifyInstance;
  /** Débit minimal d'une seconde, à part : il couperait les transferts que les autres tests gardent ouverts. */
  let impatient: FastifyInstance;
  const fresh = (): Who => ({ sub: newId(), tenant: A, email: `${newId()}@acme.test` });

  beforeAll(async () => {
    limited = await buildCoreApp({
      modules,
      verifier,
      logger,
      limits: {
        perIpPerMinute: 10_000,
        drive: {
          uploadsPerMinute: 3,
          ticketsPerMinute: 2,
          ensureFoldersPerMinute: 2,
          releasesPerMinute: 2,
          searchesPerMinute: 2,
          viewsPerMinute: 2,
          archivesPerMinute: 4,
          textsPerMinute: 2,
          textSavesPerMinute: 2,
          textRenewalsPerMinute: 2,
          archiveJobsPerMinute: 2,
          transfersGlobal: 3,
          transfersPerUser: 2,
        },
      },
    });
    impatient = await buildCoreApp({
      modules,
      verifier,
      logger,
      limits: {
        perIpPerMinute: 10_000,
        drive: { minimumRate: { bytes: 1024, windowMs: 1000 } },
      },
    });
  });

  afterAll(async () => {
    await Promise.all([limited.close(), impatient.close()]);
  });

  const on = (who: Who, method: Method, url: string, json?: unknown) =>
    call(who, method, url, { target: limited, ...(json === undefined ? {} : { json }) });

  async function session(who: Who, size: number): Promise<string> {
    const root = (await on(who, 'GET', '/drive/root')).json.nodeId as string;
    const { res, json } = await on(who, 'POST', '/drive/uploads', {
      parentId: root,
      name: `${newId()}.bin`,
      sizeBytes: size,
    });
    if (res.statusCode !== 201) throw new Error(`session refusée : ${res.body}`);
    return json.uploadId as string;
  }

  /** Un envoi de contenu qui reste ouvert : `finish` l'achève avec le reste des octets. */
  function openTransfer(who: Who, uploadId: string, size: number, target = limited) {
    const stream = new PassThrough();
    stream.write(Buffer.alloc(1));
    const pending = call(who, 'PUT', `/drive/uploads/${uploadId}/content`, {
      target,
      payload: stream,
      headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
    });
    return {
      pending,
      // La route ne lit le corps qu'après avoir pris sa place : le premier octet lu le prouve.
      holdsSlot: () =>
        vi.waitFor(
          () => {
            expect(stream.readableLength).toBe(0);
          },
          { timeout: 10_000, interval: 10 },
        ),
      finish: () => {
        stream.end(Buffer.alloc(size - 1));
      },
    };
  }

  it('limits upload sessions per user, not across users', async () => {
    const erin = fresh();
    const root = (await on(erin, 'GET', '/drive/root')).json.nodeId as string;
    const start = () =>
      on(erin, 'POST', '/drive/uploads', { parentId: root, name: newId(), sizeBytes: 1 });
    for (let i = 0; i < 3; i += 1) expect((await start()).res.statusCode).toBe(201);
    const refused = await start();
    expect(refused.res.statusCode).toBe(429);
    expect(refused.json.type).toBe('/problems/rate-limited');
    expect(refused.res.headers['retry-after']).toMatch(/^[1-9][0-9]*$/);
    expect((await session(fresh(), 1)).length).toBeGreaterThan(0);
  });

  it('limits the reading and the writing of texts per user, each on its own', async () => {
    const erin = fresh();
    const url = `/drive/nodes/${newId()}/text`;
    for (const [method, path, body] of [
      ['GET', url, undefined],
      ['PUT', url, aText],
      ['POST', `${url}/session`, {}],
      ['PUT', `${url}/session`, { session: 'x' }],
    ] as const) {
      for (let i = 0; i < 2; i += 1) {
        expect((await on(erin, method, path, body)).res.statusCode).toBe(404);
      }
      expect((await on(erin, method, path, body)).res.statusCode).toBe(429);
    }
  });

  it('saves a text while the transfers of its writer are all taken', async () => {
    const erin = fresh();
    const root = (await on(erin, 'GET', '/drive/root')).json.nodeId as string;
    const made = await on(erin, 'POST', `/drive/nodes/${root}/documents`, {
      ...{ kind: 'text', name: 'n' },
    });
    const url = `/drive/nodes/${made.json.nodeId as string}/text`;
    const { session: writing, contentId } = (await on(erin, 'POST', `${url}/session`, {})).json;
    const sending = [];
    for (const size of [2, 3]) {
      const transfer = openTransfer(erin, await session(erin, size), size);
      await transfer.holdsSlot();
      sending.push(transfer);
    }
    const saved = await on(erin, 'PUT', url, { ...aText, session: writing, contentId });
    expect(saved.res.statusCode).toBe(200);
    // La main se garde et se rend même quand l'instance n'a plus une place.
    const other = fresh();
    const last = openTransfer(other, await session(other, 4), 4);
    await last.holdsSlot();
    const json = { session: writing };
    expect((await on(erin, 'GET', url)).res.statusCode).toBe(503);
    expect((await on(erin, 'PUT', `${url}/session`, json)).res.statusCode).toBe(200);
    expect((await on(erin, 'POST', `${url}/session/end`, json)).res.statusCode).toBe(204);
    for (const transfer of [...sending, last]) {
      transfer.finish();
      expect((await transfer.pending).res.statusCode).toBe(201);
    }
  });

  it('limits extractions and compressions together per user', async () => {
    const zoe = fresh();
    const start = (url: string, json: object) => on(zoe, 'POST', url, json);
    const nodeId = newId();
    expect((await start('/drive/extractions', { nodeId })).res.statusCode).toBe(404);
    expect((await start('/drive/compressions', { nodeIds: [nodeId] })).res.statusCode).toBe(404);
    expect((await start('/drive/extractions', { nodeId })).res.statusCode).toBe(429);
  });

  it('limits download tickets and folder batches per user', async () => {
    const fay = fresh();
    const root = (await on(fay, 'GET', '/drive/root')).json.nodeId as string;
    const ensure = () => on(fay, 'POST', '/drive/folders/ensure', { parentId: root, paths: ['a'] });
    expect((await ensure()).res.statusCode).toBeLessThan(300);
    expect((await ensure()).res.statusCode).toBeLessThan(300);
    expect((await ensure()).res.statusCode).toBe(429);
    const file = await uploadVia(fay, root, 't.txt', Buffer.from('t'));
    const issue = () => on(fay, 'POST', `/drive/nodes/${file.json.nodeId as string}/download`);
    expect((await issue()).res.statusCode).toBe(200);
    expect((await issue()).res.statusCode).toBe(200);
    expect((await issue()).res.statusCode).toBe(429);
  });

  it('limits releases per user', async () => {
    const gil = fresh();
    const root = (await on(gil, 'GET', '/drive/root')).json.nodeId as string;
    const file = await uploadVia(gil, root, 'r.bin', Buffer.from('r'));
    const release = () => on(gil, 'POST', `/drive/nodes/${file.json.nodeId as string}/release`, {});
    // Refusals (not releasable) count too: the limit is on the route, not on the outcome.
    expect((await release()).res.statusCode).toBe(409);
    expect((await release()).res.statusCode).toBe(409);
    const third = await release();
    expect([third.res.statusCode, third.json.type]).toEqual([429, '/problems/rate-limited']);
    expect((await on(fresh(), 'GET', '/drive/root')).res.statusCode).toBe(200);
  });

  it('limits searches per user', async () => {
    const ivy = fresh();
    expect((await on(ivy, 'GET', '/drive/search?q=a')).res.statusCode).toBe(200);
    expect((await on(ivy, 'GET', '/drive/search?q=b')).res.statusCode).toBe(200);
    expect((await on(ivy, 'GET', '/drive/search?q=a')).res.statusCode).toBe(429);
    expect((await on(fresh(), 'GET', '/drive/search?q=a')).res.statusCode).toBe(200);
  });

  it('limits recent files and favorites per user, together', async () => {
    const jan = fresh();
    expect((await on(jan, 'GET', '/drive/recent')).res.statusCode).toBe(200);
    expect((await on(jan, 'GET', '/drive/favorites')).res.statusCode).toBe(200);
    expect((await on(jan, 'GET', '/drive/recent')).res.statusCode).toBe(429);
    expect((await on(jan, 'GET', '/drive/favorites')).res.statusCode).toBe(429);
  });

  /** 24 Mio de fichiers : plus que ne gardent les tampons du réseau, une archive sans lecteur reste en cours. */
  async function heavy(who: Who): Promise<string[]> {
    const root = await rootOf(who);
    const bytes = randomBytes(2 ** 20);
    const ids: string[] = [];
    for (let i = 0; i < 24; i += 1) {
      ids.push((await uploadVia(who, root, `${String(i)}.bin`, bytes)).json.nodeId as string);
    }
    return ids;
  }

  it('serves one archive at a time per user, and frees the slot when the client leaves', async () => {
    const kim = fresh();
    const nodeIds = await heavy(kim);
    const issue = () => on(kim, 'POST', '/drive/archives', { nodeIds });
    const [first, second] = [await issue(), await issue()];
    const origin = await limited.listen({ port: 0, host: '127.0.0.1' });
    const running = await fetch(`${origin}${first.json.url as string}`);
    expect(running.status).toBe(200);
    // Refusée dès la demande : un lien qui échoue ne dirait rien à l'utilisateur.
    const third = await issue();
    expect([third.res.statusCode, third.json.type]).toEqual([429, '/problems/archive-in-progress']);
    expect((await limited.inject({ url: second.json.url as string })).statusCode).toBe(429);
    await running.body?.cancel();
    await vi.waitFor(
      async () => {
        const again = await fetch(`${origin}${second.json.url as string}`);
        expect(again.status).toBe(200);
        await again.body?.cancel();
      },
      { timeout: 10_000, interval: 50 },
    );
    // Une demande refusée compte aussi : la quatrième est la dernière de la minute.
    await issue();
    const { res, json } = await issue();
    expect([res.statusCode, json.type]).toEqual([429, '/problems/rate-limited']);
  });

  it('cuts an archive whose client stops reading', async () => {
    const lea = fresh();
    const { json } = await call(lea, 'POST', '/drive/archives', {
      target: impatient,
      json: { nodeIds: await heavy(lea) },
    });
    const origin = await impatient.listen({ port: 0, host: '127.0.0.1' });
    const stalled = await fetch(`${origin}${json.url as string}`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
    await expect(stalled.arrayBuffer()).rejects.toThrow();
  });

  it('bounds concurrent transfers per user (429) and on the instance (503)', async () => {
    const gil = fresh();
    const hal = fresh();
    const size = 4096;
    const [s1, s2, s3, s4] = await Promise.all([
      session(gil, size),
      session(gil, size),
      session(gil, size),
      session(hal, size),
    ]);
    const t1 = openTransfer(gil, s1, size);
    const t2 = openTransfer(gil, s2, size);
    await Promise.all([t1.holdsSlot(), t2.holdsSlot()]);
    const third = await call(gil, 'PUT', `/drive/uploads/${s3}/content`, {
      target: limited,
      payload: Buffer.alloc(size),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(third.res.statusCode).toBe(429);
    expect(third.json.type).toBe('/problems/too-many-transfers');
    const t4 = openTransfer(hal, s4, size);
    await t4.holdsSlot();
    const ivy = fresh();
    const s5 = await session(ivy, 1);
    const full = await call(ivy, 'PUT', `/drive/uploads/${s5}/content`, {
      target: limited,
      payload: Buffer.alloc(1),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(full.res.statusCode).toBe(503);
    expect(full.res.headers['retry-after']).toBe('5');
    for (const t of [t1, t2, t4]) t.finish();
    for (const t of [t1, t2, t4]) expect((await t.pending).res.statusCode).toBe(201);
    const again = await call(gil, 'PUT', `/drive/uploads/${s3}/content`, {
      target: limited,
      payload: Buffer.alloc(size),
      headers: { 'content-type': 'application/octet-stream' },
    });
    expect(again.res.statusCode).toBe(201);
  });

  it('cuts an upload slower than the minimum rate and frees the reservation', async () => {
    const jay = fresh();
    const before = (await on(jay, 'GET', '/drive/usage')).json.reservedBytes as number;
    const uploadId = await session(jay, 4096);
    const stalled = openTransfer(jay, uploadId, 4096, impatient);
    const { res, json } = await stalled.pending;
    expect(res.statusCode).toBe(408);
    expect(json.type).toBe('/problems/transfer-too-slow');
    expect((await on(jay, 'GET', '/drive/usage')).json.reservedBytes).toBe(before);
  });
});
