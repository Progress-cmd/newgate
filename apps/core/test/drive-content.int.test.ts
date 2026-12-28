// Aperçus sur l'origine de contenu (D-94) : émission par l'API, octets par `GET /d`, ticket en en-tête.
import { createHash, randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import {
  createS3BlobStorage,
  createTransferGate,
  DRIVE_MIGRATIONS_DIR,
  registerDriveContentRoutes,
  type S3BlobStorage,
  sniffMedia,
} from '@newgate/module-drive';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { newId, parseTenantId } from '@newgate/platform';
import { createTokenVerifier, registerProblemHandling } from '@newgate/platform/http';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3, type TestS3 } from '@newgate/testing';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildCoreApp } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const CONTENT = 'https://content.example.test';
const CONTENT_HOST = 'content.example.test';
const APP_HOST = 'app.example.test';

const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let privateKey: KeyPair['privateKey'];
let verifier: ReturnType<typeof createTokenVerifier>;
let mdb: ModuleTestDatabase;
let s3: TestS3;
let storage: S3BlobStorage;
let modules: CoreModules;
/** Vrai : toute lecture d'objet échoue. */
let failing = false;
/** Avec origine de contenu ; sans ; avec 2 transferts au plus sur l'instance. */
let app: FastifyInstance;
let bare: FastifyInstance;
let small: FastifyInstance;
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

/** Tant que `held` n'est pas nul, chaque lecture d'objet attend : les transferts restent ouverts. */
let held: (() => void)[] | null = null;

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
    bucket: 'newgate-content-test',
    accessKeyId: s3.accessKeyId,
    secretAccessKey: s3.secretAccessKey,
  });
  await storage.ensureBucket();
  const holding: S3BlobStorage = {
    ...storage,
    get: async (key, range) => {
      if (failing) throw new Error('S3 injoignable');
      const waiting = held;
      if (waiting !== null) await new Promise<void>((resume) => waiting.push(resume));
      return storage.get(key, range);
    },
  };
  const resources = { storage: holding, maxUploadBytes: 2 ** 20 };
  const names = ['tenancy', 'identity', 'authz', 'drive'];
  modules = composeModules(names, (m) => mdb.open(m), { ...resources, contentUrl: CONTENT });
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
  bare = await buildCoreApp({
    modules: composeModules(names, (m) => mdb.open(m), resources),
    verifier,
    logger,
  });
  small = await buildCoreApp({
    modules,
    verifier,
    logger,
    limits: { perIpPerMinute: 1200, drive: { transfersGlobal: 2 } },
  });
});

afterAll(async () => {
  await Promise.all([app.close(), bare.close(), small.close()]);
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

async function api(
  who: Who | null,
  method: Method,
  url: string,
  json?: unknown,
  target: FastifyInstance = app,
) {
  const res = await target.inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      host: APP_HOST,
      ...(who === null ? {} : { authorization: `Bearer ${await token(who)}` }),
    },
    ...(json === undefined ? {} : { payload: json as object }),
  });
  const body = res.headers['content-type']?.toString().includes('json')
    ? (JSON.parse(res.body) as Record<string, unknown> & { type?: string })
    : {};
  return { res, json: body };
}

const ok = async (who: Who, method: Method, url: string, json?: unknown) => {
  const { res, json: body } = await api(who, method, url, json);
  if (res.statusCode >= 300)
    throw new Error(`${method} ${url} → ${String(res.statusCode)} ${res.body}`);
  return body;
};

/** Un PNG d'un pixel carré, suivi d'octets quelconques. */
const png = (tail = 32) =>
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    Buffer.from('0000000100000001', 'hex'),
    randomBytes(tail),
  ]);

/** Téléverse et déclare sain, avec le type que reconnaîtrait le gestionnaire d'analyse. */
async function cleanFile(who: Who, bytes: Buffer, name = `${newId()}.png`) {
  const root = (await ok(who, 'GET', '/drive/root')).nodeId as string;
  const { uploadId } = (await ok(who, 'POST', '/drive/uploads', {
    parentId: root,
    name,
    sizeBytes: bytes.length,
  })) as { uploadId: string };
  const res = await app.inject({
    method: 'PUT',
    url: `/api/v1/drive/uploads/${uploadId}/content`,
    headers: {
      authorization: `Bearer ${await token(who)}`,
      'content-type': 'application/octet-stream',
    },
    payload: bytes,
  });
  const nodeId = (JSON.parse(res.body) as { nodeId: string }).nodeId;
  const media = sniffMedia(bytes);
  const { rows } = await mdb.env.superuser.query<{ blobId: string }>(
    `update drive.blobs set scan_status = 'clean', scanned_seq = scan_seq, media_type = $2, media_pixels = $3
      where blob_id = (select blob_id from drive.nodes where node_id = $1)
     returning blob_id::text as "blobId"`,
    [nodeId, media?.type ?? null, media?.pixels ?? null],
  );
  return { nodeId, blobId: rows[0]?.blobId ?? '' };
}

async function preview(who: Who, nodeId: string) {
  const body = (await ok(who, 'POST', `/drive/nodes/${nodeId}/preview`)) as {
    kind: string;
    url: string;
  };
  return { ...body, ticket: body.url.slice(body.url.indexOf('#t=') + 3) };
}

async function previewed(who: Who = alice, bytes: Buffer = png()) {
  const file = await cleanFile(who, bytes);
  return { ...file, bytes, ...(await preview(who, file.nodeId)) };
}

/** `GET /d` comme la page de visionneuse : hôte de contenu, ticket en en-tête. */
function get(
  ticket: string | null,
  headers: Record<string, string> = {},
  url = '/d',
  target: FastifyInstance = app,
) {
  return target.inject({
    method: 'GET',
    url,
    headers: {
      host: CONTENT_HOST,
      ...(ticket === null ? {} : { authorization: `Ticket ${ticket}` }),
      ...headers,
    },
  });
}

const HEADERS = {
  'content-disposition': 'inline',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': "sandbox; default-src 'none'",
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'access-control-allow-origin': '*',
  'access-control-expose-headers':
    'content-length, content-range, accept-ranges, content-type, retry-after',
};

describe('preview issuance', () => {
  it('answers the page of the viewer, never cached', async () => {
    const file = await cleanFile(alice, png());
    const { res, json } = await api(alice, 'POST', `/drive/nodes/${file.nodeId}/preview`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(json).sort()).toEqual(['expiresAt', 'kind', 'url']);
    expect(json.kind).toBe('image');
    expect(json.url).toMatch(new RegExp(`^${CONTENT}/v/image\\.html#t=${A}\\.[A-Za-z0-9_-]{43}$`));
    const pdf = await cleanFile(alice, Buffer.from('%PDF-1.7\nx'), `${newId()}.pdf`);
    expect((await preview(alice, pdf.nodeId)).url).toContain(`${CONTENT}/v/pdf.html#t=`);
  });

  it('shows the kind on the node, and previews as enabled', async () => {
    const file = await cleanFile(alice, png());
    expect((await ok(alice, 'GET', `/drive/nodes/${file.nodeId}`)).preview).toBe('image');
    expect((await ok(alice, 'GET', '/drive/usage')).previewEnabled).toBe(true);
  });

  it('takes a version, and answers 404 for an unknown one', async () => {
    const file = await cleanFile(alice, png());
    const version = newId();
    await mdb.env.superuser.query(
      `insert into drive.versions (tenant_id, version_id, node_id, blob_id, size_bytes, author_id, content_at)
       select tenant_id, $2, node_id, blob_id, size_bytes, owner_id, created_at
         from drive.nodes where node_id = $1`,
      [file.nodeId, version],
    );
    const url = `/drive/nodes/${file.nodeId}/preview`;
    expect((await api(alice, 'POST', url, { versionId: version })).res.statusCode).toBe(200);
    expect((await api(alice, 'POST', url, { versionId: newId() })).res.statusCode).toBe(404);
    expect((await api(alice, 'POST', url, { extra: 1 })).res.statusCode).toBe(400);
  });

  it('answers 422 with the reason, and 409 of the status', async () => {
    const problem = async (nodeId: string) => {
      const { res, json } = await api(alice, 'POST', `/drive/nodes/${nodeId}/preview`);
      return [res.statusCode, json.type, json.reason];
    };
    const svg = await cleanFile(alice, Buffer.from('<svg\0/>'), `${newId()}.svg`);
    expect(await problem(svg.nodeId)).toEqual([422, '/problems/preview-unavailable', 'format']);
    const large = await cleanFile(alice, png());
    await mdb.env.superuser.query(
      'update drive.blobs set media_pixels = 100000001 where blob_id = $1',
      [large.blobId],
    );
    expect(await problem(large.nodeId)).toEqual([
      422,
      '/problems/preview-unavailable',
      'too-large',
    ]);
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Test.Signature',
              media_type = null, media_pixels = null where blob_id = $1`,
      [large.blobId],
    );
    expect(await problem(large.nodeId)).toEqual([409, '/problems/file-infected', undefined]);
  });

  it('answers 404 to Bob and Carol like for an unknown id, and 401 without a token', async () => {
    const file = await cleanFile(alice, png());
    const unknown = await api(alice, 'POST', `/drive/nodes/${newId()}/preview`);
    for (const who of [bob, carol]) {
      const { res, json } = await api(who, 'POST', `/drive/nodes/${file.nodeId}/preview`);
      expect([res.statusCode, json.type]).toEqual([404, '/problems/not-found']);
      expect(json.title).toBe(unknown.json.title);
    }
    expect((await api(null, 'POST', `/drive/nodes/${file.nodeId}/preview`)).res.statusCode).toBe(
      401,
    );
  });

  it('is off without a content origin', async () => {
    const file = await cleanFile(alice, png());
    const usage = await api(alice, 'GET', '/drive/usage', undefined, bare);
    expect(usage.json.previewEnabled).toBe(false);
    const node = await api(alice, 'GET', `/drive/nodes/${file.nodeId}`, undefined, bare);
    expect(node.json.preview).toBeNull();
    // La même réponse pour tous, que l'élément existe ou non : elle ne dit rien de lui.
    for (const [who, nodeId] of [
      [alice, file.nodeId],
      [alice, newId()],
      [bob, file.nodeId],
      [carol, file.nodeId],
    ] as const) {
      const issued = await api(who, 'POST', `/drive/nodes/${nodeId}/preview`, undefined, bare);
      expect([issued.res.statusCode, issued.json.type, issued.json.reason]).toEqual([
        422,
        '/problems/preview-unavailable',
        'disabled',
      ]);
    }
    const anonymous = await api(
      null,
      'POST',
      `/drive/nodes/${file.nodeId}/preview`,
      undefined,
      bare,
    );
    expect(anonymous.res.statusCode).toBe(401);
    const { ticket } = await preview(alice, file.nodeId);
    expect((await get(ticket, {}, '/d', bare)).statusCode).toBe(404);
  });
});

describe('the per-address limiter in front of GET /d', () => {
  it('answers 429 with the CORS headers of the route, so that the page can read it', async () => {
    const throttled = await buildCoreApp({
      modules,
      verifier,
      logger,
      limits: { perIpPerMinute: 1 },
    });
    try {
      const first = await get(null, {}, '/d', throttled);
      expect(first.statusCode).toBe(404);
      const second = await get(null, {}, '/d', throttled);
      expect(second.statusCode).toBe(429);
      expect(second.headers).toMatchObject({
        'access-control-allow-origin': '*',
        'access-control-expose-headers': HEADERS['access-control-expose-headers'],
      });
      expect(second.headers['retry-after']).toMatch(/^\d+$/);
      // Les autres routes ne gagnent aucun en-tête CORS.
      const api = await get(null, {}, '/api/v1/me', throttled);
      expect(api.statusCode).toBe(429);
      expect(api.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await throttled.close();
    }
  });
});

describe('GET /d', () => {
  it('serves the recognised type, whatever the name, with the headers of D-94 to the letter', async () => {
    const bytes = png(200);
    const file = await cleanFile(alice, bytes, `${newId()}.pdf`);
    const { ticket, kind } = await preview(alice, file.nodeId);
    expect(kind).toBe('image');
    const res = await get(ticket);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(bytes)).toBe(true);
    const { date, connection, 'x-request-id': id, ...headers } = res.headers;
    expect(headers).toEqual({
      ...HEADERS,
      'content-type': 'image/png',
      'content-length': String(bytes.length),
      etag: `"${createHash('sha256').update(bytes).digest('hex')}"`,
      'accept-ranges': 'bytes',
    });
    expect([date, connection, id].every((h) => typeof h === 'string')).toBe(true);
  });

  it('serves a range with 206, 416 beyond the content, and honours If-Range', async () => {
    const { ticket, bytes } = await previewed();
    const part = await get(ticket, { range: 'bytes=4-9' });
    expect(part.statusCode).toBe(206);
    expect(part.headers).toMatchObject({
      ...HEADERS,
      'content-range': `bytes 4-9/${String(bytes.length)}`,
      'content-length': '6',
    });
    expect(part.rawPayload.equals(bytes.subarray(4, 10))).toBe(true);
    const beyond = await get(ticket, { range: `bytes=${String(bytes.length)}-` });
    expect(beyond.statusCode).toBe(416);
    expect(beyond.headers).toMatchObject({
      ...HEADERS,
      'content-disposition': 'inline',
      'content-range': `bytes */${String(bytes.length)}`,
    });
    expect((await get(ticket, { range: 'bytes=0-1', 'if-range': '"autre"' })).statusCode).toBe(200);
  });

  const notFound = (res: { statusCode: number; body: string }) => [
    res.statusCode,
    (JSON.parse(res.body) as { type: string }).type,
  ];
  const NOT_FOUND = [404, '/problems/not-found'];

  it('answers only on the content host', async () => {
    const { ticket } = await previewed();
    expect(notFound(await get(ticket, { host: APP_HOST }))).toEqual(NOT_FOUND);
    expect((await get(ticket)).statusCode).toBe(200);
  });

  it('refuses any Sec-Fetch-Dest but empty, without using the ticket', async () => {
    const { ticket, blobId } = await previewed();
    for (const dest of ['document', 'iframe', 'image', 'script', '']) {
      expect(notFound(await get(ticket, { 'sec-fetch-dest': dest })), dest).toEqual(NOT_FOUND);
    }
    const uses = async () =>
      (
        await mdb.env.superuser.query<{ uses: number }>(
          'select uses from drive.download_tickets where blob_id = $1',
          [blobId],
        )
      ).rows[0]?.uses;
    expect(await uses()).toBe(0);
    expect((await get(ticket, { 'sec-fetch-dest': 'empty' })).statusCode).toBe(200);
    expect((await get(ticket)).statusCode).toBe(200);
    expect(await uses()).toBe(2);
  });

  it('takes the ticket from Authorization only', async () => {
    const { ticket } = await previewed();
    const res = await get(null);
    expect(notFound(res)).toEqual(NOT_FOUND);
    expect(res.headers).toMatchObject({
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    for (const authorization of [`Bearer ${ticket}`, ticket, 'Ticket', `Ticket ${ticket} x`]) {
      expect((await get(null, { authorization })).statusCode, authorization).toBe(404);
    }
    for (const url of [`/d/${ticket}`, '/d/', `/d/a/${ticket}`]) {
      expect((await get(null, {}, url)).statusCode, url).toBe(404);
      expect((await get(ticket, {}, url)).statusCode, url).toBe(404);
    }
    expect((await get(null, {}, `/d?t=${ticket}`)).statusCode).toBe(404);
    const [, secret = ''] = ticket.split('.');
    expect((await get(`${B}.${secret}`)).statusCode).toBe(404);
  });

  it('has no HEAD, and does not cross over with the download ticket', async () => {
    const { ticket, nodeId } = await previewed();
    const head = await app.inject({
      method: 'HEAD',
      url: '/d',
      headers: { host: CONTENT_HOST, authorization: `Ticket ${ticket}` },
    });
    expect(head.statusCode).toBe(404);
    const { url } = (await ok(alice, 'POST', `/drive/nodes/${nodeId}/download`)) as {
      url: string;
    };
    expect((await get(url.slice(url.lastIndexOf('/') + 1))).statusCode).toBe(404);
    const crossed = await app.inject({ method: 'GET', url: `/api/v1/drive/downloads/${ticket}` });
    expect(crossed.statusCode).toBe(404);
  });

  it('rechecks the status of the content, the right and the account', async () => {
    const infected = await previewed();
    expect((await get(infected.ticket)).statusCode).toBe(200);
    await mdb.env.superuser.query(
      `update drive.blobs set scan_status = 'infected', scan_signature = 'Test.Signature',
              media_type = null, media_pixels = null where blob_id = $1`,
      [infected.blobId],
    );
    expect(notFound(await get(infected.ticket))).toEqual(NOT_FOUND);

    const trashed = await previewed();
    await ok(alice, 'DELETE', `/drive/nodes/${trashed.nodeId}`);
    expect(notFound(await get(trashed.ticket))).toEqual(NOT_FOUND);

    const disabled = await previewed(dora);
    await mdb.env.superuser.query(
      `update identity.users set status = 'disabled' where keycloak_sub = $1`,
      [dora.sub],
    );
    expect(notFound(await get(disabled.ticket))).toEqual(NOT_FOUND);
  });

  it('answers the pre-flight without a ticket, without credentials', async () => {
    const res = await app.inject({
      method: 'OPTIONS',
      url: '/d',
      headers: {
        host: CONTENT_HOST,
        origin: 'null',
        'access-control-request-method': 'GET',
        'access-control-request-headers': 'authorization,range',
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.body).toBe('');
    expect(res.headers).toMatchObject({
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, range',
      'access-control-max-age': '600',
    });
    expect(res.headers).not.toHaveProperty('access-control-allow-credentials');
    const onApp = await app.inject({ method: 'OPTIONS', url: '/d', headers: { host: APP_HOST } });
    expect(onApp.statusCode).toBe(404);
    expect((await get((await previewed()).ticket)).headers).not.toHaveProperty(
      'access-control-allow-credentials',
    );
  });
});

/** Lance `n` requêtes qui restent ouvertes, et attend qu'elles tiennent toutes leur place. */
async function hold(n: number, request: () => Promise<{ statusCode: number }>) {
  held ??= [];
  const before = held.length;
  const pending = Array.from({ length: n }, () => request());
  await vi.waitFor(() => {
    expect(held?.length).toBe(before + n);
  }, 10_000);
  return pending;
}

function releaseAll() {
  const waiting = held ?? [];
  held = null;
  for (const resume of waiting) resume();
}

describe('preview transfer limits', () => {
  it('lets 16 previews of a user run, refuses the 17th, and leaves downloads alone', async () => {
    const { ticket, nodeId } = await previewed();
    const link = async () =>
      (await ok(alice, 'POST', `/drive/nodes/${nodeId}/download`)) as { url: string };
    const { url } = await link();
    const open = await hold(16, () => get(ticket));
    const over = await get(ticket);
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '5']);
    expect(over.headers['access-control-allow-origin']).toBe('*');
    // Les téléchargements gardent leurs 8 places.
    const downloads = await hold(8, () => app.inject({ method: 'GET', url }));
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(429);
    releaseAll();
    for (const res of await Promise.all([...open, ...downloads])) expect(res.statusCode).toBe(200);
    expect((await get(ticket)).statusCode).toBe(200);
  }, 60_000);

  it('counts previews within the transfers of the instance (503)', async () => {
    const { ticket } = await previewed();
    const open = await hold(2, () => get(ticket, {}, '/d', small));
    const over = await get(ticket, {}, '/d', small);
    expect(over.statusCode).toBe(503);
    expect(over.headers['access-control-allow-origin']).toBe('*');
    releaseAll();
    for (const res of await Promise.all(open)) expect(res.statusCode).toBe(200);
  }, 60_000);
});

describe('preview ticket checks, bounded before the database', () => {
  /**
   * Ralentit la vérification du compte, faite pendant qu'une connexion du pool de drive (5) est tenue, et relève
   * le nombre de vérifications en cours à la fois.
   */
  function slowChecks(ms: number) {
    const identity = modules.identity;
    if (identity === undefined) throw new Error('identity absent');
    const real = identity.getUser.bind(identity);
    const seen = { now: 0, most: 0, total: 0 };
    const spy = vi.spyOn(identity, 'getUser').mockImplementation(async (t, userId) => {
      seen.now += 1;
      seen.total += 1;
      seen.most = Math.max(seen.most, seen.now);
      await new Promise((resume) => setTimeout(resume, ms));
      try {
        return await real(t, userId);
      } finally {
        seen.now -= 1;
      }
    });
    const restore = () => {
      spy.mockRestore();
    };
    return { seen, restore };
  }

  const from = (ip: string, ticket: string) =>
    app.inject({
      method: 'GET',
      url: '/d',
      remoteAddress: ip,
      headers: { host: CONTENT_HOST, authorization: `Ticket ${ticket}`, range: 'bytes=0-1' },
    });

  /** Temps qu'attend une lecture d'un autre tenant sur le même pool. */
  async function otherTenantRead(nodeId: string, userId: string): Promise<number> {
    const start = performance.now();
    await modules.drive?.getNode(parseTenantId(B), { userId }, nodeId);
    return performance.now() - start;
  }

  async function bobFile() {
    const { nodeId } = await cleanFile(bob, png());
    const { rows } = await mdb.env.superuser.query<{ owner: string }>(
      'select owner_id::text as owner from drive.nodes where node_id = $1',
      [nodeId],
    );
    return { nodeId, userId: rows[0]?.owner ?? '' };
  }

  it('refuses a burst of one address on a saturated ticket, and leaves the pool to others', async () => {
    const { ticket } = await previewed();
    const other = await bobFile();
    const open = await hold(16, () => get(ticket));
    const checks = slowChecks(40);
    try {
      const burst = Array.from({ length: 200 }, () => from('192.0.2.1', ticket));
      await vi.waitFor(() => {
        expect(checks.seen.now).toBeGreaterThan(0);
      });
      expect(await otherTenantRead(other.nodeId, other.userId)).toBeLessThan(500);
      const answers = await Promise.all(burst);
      expect(new Set(answers.map((r) => r.statusCode))).toEqual(new Set([429]));
      expect(checks.seen.most).toBeLessThanOrEqual(3);
      // 16 au plus de cette adresse ont atteint la base : le reste est refusé avant.
      expect(checks.seen.total).toBeLessThanOrEqual(16);
      for (const answer of answers) {
        expect(answer.headers).toMatchObject({
          'retry-after': '5',
          'access-control-allow-origin': '*',
        });
        expect(answer.headers['access-control-expose-headers']).toContain('retry-after');
      }
      // Places de vérification rendues : la même adresse est de nouveau entendue jusqu'à la base.
      const before = checks.seen.total;
      await from('192.0.2.1', ticket);
      expect(checks.seen.total).toBe(before + 1);
    } finally {
      checks.restore();
      releaseAll();
    }
    for (const res of await Promise.all(open)) expect(res.statusCode).toBe(200);
  }, 60_000);

  it('bounds the checks of many addresses and tickets at once', async () => {
    const tickets = [(await previewed()).ticket, (await previewed()).ticket];
    const other = await bobFile();
    const checks = slowChecks(20);
    try {
      const burst = Array.from({ length: 160 }, (_, i) =>
        from(`198.51.100.${String(i % 10)}`, tickets[i % 2] ?? ''),
      );
      await vi.waitFor(() => {
        expect(checks.seen.now).toBeGreaterThan(0);
      });
      expect(await otherTenantRead(other.nodeId, other.userId)).toBeLessThan(500);
      const statuses = (await Promise.all(burst)).map((r) => r.statusCode);
      expect(checks.seen.most).toBeLessThanOrEqual(3);
      // Au plus 64 vérifications en cours ou en attente sur l'instance : 503 au-delà.
      expect(statuses).toContain(503);
      expect(statuses.every((s) => [206, 429, 503].includes(s))).toBe(true);
      expect((await from('198.51.100.1', tickets[0] ?? '')).statusCode).toBe(206);
    } finally {
      checks.restore();
    }
  }, 60_000);

  it('lets the burst of pdf.js pass: 11 simultaneous ranges on one ticket', async () => {
    const { ticket } = await previewed();
    const checks = slowChecks(20);
    try {
      const answers = await Promise.all(
        Array.from({ length: 11 }, () => from('203.0.113.7', ticket)),
      );
      expect(answers.map((r) => r.statusCode)).toEqual(Array<number>(11).fill(206));
    } finally {
      checks.restore();
    }
  }, 60_000);
});

describe('preview transfer places are given back', () => {
  it('after a success, a 416, a client abort and a storage error', async () => {
    const gate = createTransferGate({ global: 64, perUser: 8 });
    const count = { held: 0, taken: 0 };
    const target = Fastify();
    registerProblemHandling(target);
    if (modules.drive === undefined) throw new Error('drive absent');
    registerDriveContentRoutes(target, {
      drive: modules.drive,
      contentUrl: CONTENT,
      transfers: {
        acquire: (key, kind) => {
          const slot = gate.acquire(key, kind);
          if (typeof slot !== 'function') return slot;
          count.held += 1;
          count.taken += 1;
          let given = false;
          return () => {
            if (!given) count.held -= 1;
            given = true;
            slot();
          };
        },
      },
    });
    await target.listen({ port: 0, host: '127.0.0.1' });
    const address = target.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const { ticket } = await previewed();

    /** Une vraie connexion ; `abort` : coupée par le client pendant que l'objet se lit. */
    const call = (headers: Record<string, string> = {}, abort?: Promise<void>) =>
      new Promise<number | 'aborted'>((resolve) => {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            path: '/d',
            agent: false,
            headers: { host: CONTENT_HOST, authorization: `Ticket ${ticket}`, ...headers },
          },
          (res) => {
            res.resume();
            res.on('end', () => {
              resolve(res.statusCode ?? 0);
            });
          },
        );
        req.on('error', () => {
          resolve('aborted');
        });
        req.end();
        void abort?.then(() => req.destroy());
      });
    const givenBack = () =>
      vi.waitFor(() => {
        expect(count.held).toBe(0);
      });

    try {
      expect(await call()).toBe(200);
      await givenBack();
      expect(await call({ range: 'bytes=999999-' })).toBe(416);
      await givenBack();
      failing = true;
      expect(await call()).toBe(500);
      failing = false;
      await givenBack();

      held = [];
      let abort = () => {};
      const aborted = call({}, new Promise<void>((resolve) => (abort = resolve)));
      await vi.waitFor(() => {
        expect(count.held).toBe(1);
        expect(held?.length).toBe(1);
      });
      abort();
      expect(await aborted).toBe('aborted');
      await givenBack();
      releaseAll();
      expect(count.taken).toBe(4);
    } finally {
      failing = false;
      releaseAll();
      await target.close();
    }
  }, 60_000);
});

describe('tickets and logs', () => {
  it('never writes a preview ticket, even at trace level, even misplaced in the path', async () => {
    const file = await cleanFile(alice, png());
    logLines.length = 0;
    const { ticket } = await preview(alice, file.nodeId);
    const [, secret = ''] = ticket.split('.');
    await get(ticket);
    await get(ticket, { host: APP_HOST });
    await get(ticket, { 'sec-fetch-dest': 'document' });
    await get(null, {}, `/d/${ticket}`);
    await get(null, {}, `/d?t=${ticket}`);
    await get(`${ticket}x`);
    expect(logLines.length).toBeGreaterThan(5);
    expect(logLines.join('\n')).toContain('/d');
    expect(logLines.join('\n')).not.toContain(secret);
  });
});
