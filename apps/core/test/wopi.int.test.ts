// Hôte WOPI (D-85, D-86) : routes lues et écrites par l'éditeur, montées à la racine de core.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import {
  type ClientRequest,
  createServer,
  type IncomingMessage,
  request as httpRequest,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { AUTHZ_MIGRATIONS_DIR } from '@newgate/module-authz';
import {
  blobKey,
  BlobNotFoundError,
  createS3BlobStorage,
  DRIVE_MIGRATIONS_DIR,
  MAX_EDITABLE_BYTES,
  type S3BlobStorage,
} from '@newgate/module-drive';
import { IDENTITY_MIGRATIONS_DIR } from '@newgate/module-identity';
import { TENANCY_MIGRATIONS_DIR } from '@newgate/module-tenancy';
import { type ModuleDatabase, newId, parseTenantId } from '@newgate/platform';
import { createTokenVerifier } from '@newgate/platform/http';
import { startModuleTestDatabase, type ModuleTestDatabase } from '@newgate/platform/testing';
import { startS3, type TestS3 } from '@newgate/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCoreApp, type CoreLimits, DEFAULT_CORE_LIMITS } from '../src/app.ts';
import { composeModules, type CoreModules } from '../src/modules.ts';

const ISSUER = 'https://issuer.test/realms/newgate';
const WOPI_URL = 'http://core.test:3000';
const logLines: string[] = [];
const logger = pino({ level: 'trace' }, { write: (line: string) => void logLines.push(line) });

type KeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let privateKey: KeyPair['privateKey'];
let verifier: ReturnType<typeof createTokenVerifier>;
let mdb: ModuleTestDatabase;
let s3: TestS3;
let storage: S3BlobStorage;
let modules: CoreModules;
let app: FastifyInstance;
/** Éditeur fictif : il accepte toute WebSocket et ne dit rien. */
const editor = createServer().on('upgrade', (_, socket) => {
  socket.on('error', () => undefined);
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
  );
});
/** Transactions ouvertes, tous modules confondus. */
let transactions = 0;
/** Objets S3 écrits par l'appli. */
const writtenKeys = new Set<string>();
/** Écritures S3 retenues tant que cette promesse n'est pas tenue. */
let gate: { opened: Promise<void>; open: () => void; reached: () => void } | null = null;
/** Pannes provoquées, remises à zéro avant chaque test. */
const faults = {
  /** S3 refuse les lectures et les écritures, ou coupe une lecture commencée. */
  storage: null as 'refuse' | 'cut' | null,
  /** Transactions du drive encore servies après une écriture S3 ; au-delà, la base est en panne. */
  driveAfterPut: null as number | null,
  driveLeft: null as number | null,
};

// --- Éditeur fictif : ses clés de preuve, et une découverte dont les lectures sont comptées. ---

const keyPair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const collabora = keyPair();
const stranger = keyPair();
const proofKeysOf = (key: KeyObject) => ({ current: key, old: key });
const discovery = {
  published: proofKeysOf(collabora.publicKey) as ReturnType<typeof proofKeysOf> | null,
  cached: null as ReturnType<typeof proofKeysOf> | null,
  reads: 0,
  editPath: () => Promise.resolve('/browser/38e5d6ebeb/cool.html'),
  cachedProofKeys: () => discovery.cached,
  proofKeys: () => {
    discovery.reads += 1;
    if (discovery.published === null) return Promise.reject(new Error('injoignable'));
    discovery.cached = discovery.published;
    return Promise.resolve(discovery.published);
  },
};

interface Who {
  sub: string;
  tenant: string;
  email: string;
}
const alice: Who = { sub: newId(), tenant: '', email: 'alice@acme.test' };
const carol: Who = { sub: newId(), tenant: '', email: 'carol@acme.test' };
const bob: Who = { sub: newId(), tenant: '', email: 'bob@globex.test' };

const RELAXED: CoreLimits = { perIpPerMinute: 100_000, drive: { editsPerMinute: 10_000 } };

const build = (limits: CoreLimits = RELAXED) => buildCoreApp({ modules, verifier, logger, limits });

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
  const { endpoint, region, accessKeyId, secretAccessKey } = s3;
  storage = createS3BlobStorage({
    endpoint,
    region,
    bucket: 'newgate-wopi-test',
    accessKeyId,
    secretAccessKey,
  });
  await storage.ensureBucket();
  const counted = (module: string): ModuleDatabase => {
    const db = mdb.open(module);
    return {
      ...db,
      withTenant: (tenantId, fn) => {
        transactions += 1;
        if (module === 'drive' && faults.driveLeft !== null) {
          if (faults.driveLeft === 0) return Promise.reject(new Error('base injoignable'));
          faults.driveLeft -= 1;
        }
        return db.withTenant(tenantId, fn);
      },
    };
  };
  await new Promise<void>((resolve) => editor.listen(0, '127.0.0.1', resolve));
  modules = composeModules(['tenancy', 'identity', 'authz', 'drive'], counted, {
    storage: {
      ...storage,
      put: async (key, body, size) => {
        gate?.reached();
        await gate?.opened;
        if (faults.storage !== null) throw new Error(`S3 injoignable : ${key}`);
        writtenKeys.add(key);
        const stored = await storage.put(key, body, size);
        faults.driveLeft = faults.driveAfterPut;
        return stored;
      },
      get: async (key, range) => {
        if (faults.storage === 'refuse') throw new Error(`S3 injoignable : ${key}`);
        const object = await storage.get(key, range);
        if (faults.storage === null) return object;
        await object.body.cancel();
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(new Uint8Array(10));
          },
          pull: (controller) => {
            controller.error(new Error(`S3 coupé : ${key}`));
          },
        });
        return { ...object, body };
      },
    },
    maxUploadBytes: 2 ** 30,
    office: {
      config: {
        publicUrl: 'https://office.newgate.test',
        internalUrl: `http://127.0.0.1:${String((editor.address() as AddressInfo).port)}`,
        wopiUrl: WOPI_URL,
        appUrl: 'https://app.newgate.test',
      },
      discovery,
    },
  });
  const { tenancy } = modules;
  if (tenancy === undefined) throw new Error('tenancy absent');
  const tenant = async (name: string) =>
    (await tenancy.createTenant({ kind: 'organization', name, planId: 'business' })).tenantId;
  alice.tenant = await tenant('Acme');
  carol.tenant = alice.tenant;
  bob.tenant = await tenant('Globex');
  app = await build();
});

afterAll(async () => {
  await app.close();
  editor.close();
  storage.close();
  await Promise.all([mdb.close(), s3.stop()]);
});

beforeEach(() => {
  logLines.length = 0;
  discovery.published = proofKeysOf(collabora.publicKey);
  discovery.cached = discovery.published;
  discovery.reads = 0;
  gate = null;
  Object.assign(faults, { storage: null, driveAfterPut: null, driveLeft: null });
});

// --- API de l'appli, comme dans drive.int.test.ts. ---

async function api(
  who: Who,
  method: NonNullable<InjectOptions['method']>,
  url: string,
  extra: { json?: object; payload?: Buffer; target?: FastifyInstance } = {},
) {
  const now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ typ: 'Bearer', tenant_id: who.tenant, email: who.email })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setSubject(who.sub)
    .setIssuer(ISSUER)
    .setAudience('newgate-api')
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey);
  const res = await (extra.target ?? app).inject({
    method,
    url: `/api/v1${url}`,
    headers: {
      authorization: `Bearer ${token}`,
      ...(extra.payload === undefined ? {} : { 'content-type': 'application/octet-stream' }),
    },
    ...(extra.json === undefined ? {} : { payload: extra.json }),
    ...(extra.payload === undefined ? {} : { payload: extra.payload }),
  });
  const json = res.body === '' ? {} : (JSON.parse(res.body) as Record<string, unknown>);
  return { status: res.statusCode, json };
}

const rootOf = async (who: Who) => (await api(who, 'GET', '/drive/root')).json.nodeId as string;

const docx = (size = 40): Buffer =>
  Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), randomBytes(size - 4)]);

/** Pose le verdict du contenu courant, comme le ferait le gestionnaire d'analyse (D-90). */
async function setScan(
  nodeId: string,
  status: 'pending' | 'clean' | 'infected',
  origin?: 'editor',
): Promise<string> {
  const { rows } = await mdb.env.superuser.query<{ blob_id: string }>(
    `update drive.blobs set scan_status = $2,
            scan_signature = case when $2 = 'infected' then 'Test.Signature' end,
            scanned_seq = case when $2 = 'pending' then null else scan_seq end,
            origin = coalesce($3, origin)
      where blob_id = (select blob_id from drive.nodes where node_id = $1)
     returning blob_id::text`,
    [nodeId, status, origin ?? null],
  );
  return rows[0]?.blob_id ?? '';
}

/** Téléverse un fichier, déclaré sain (`clean: false` : encore en attente d'analyse). */
async function upload(
  who: Who,
  parentId: string,
  name: string,
  bytes: Buffer,
  opts: { clean?: boolean } = {},
): Promise<string> {
  const opened = await api(who, 'POST', '/drive/uploads', {
    json: { parentId, name, sizeBytes: bytes.length },
  });
  const { status, json } = await api(
    who,
    'PUT',
    `/drive/uploads/${opened.json.uploadId as string}/content`,
    { payload: bytes },
  );
  expect(status).toBe(201);
  const nodeId = json.nodeId as string;
  if (opts.clean !== false) await setScan(nodeId, 'clean');
  return nodeId;
}

interface Opened {
  nodeId: string;
  token: string;
  bytes: Buffer;
  name: string;
}

/** Un document de cette personne, ouvert dans l'éditeur. */
async function open(who: Who = alice, size?: number): Promise<Opened> {
  const name = `secret-${newId()}.docx`;
  const bytes = docx(size);
  const nodeId = await upload(who, await rootOf(who), name, bytes);
  return { nodeId, token: await tokenFor(who, nodeId), bytes, name };
}

async function tokenFor(who: Who, nodeId: string): Promise<string> {
  const { status, json } = await api(who, 'POST', `/drive/nodes/${nodeId}/edit`);
  expect(status).toBe(200);
  return json.accessToken as string;
}

const versionsOf = async (who: Who, nodeId: string) =>
  (await api(who, 'GET', `/drive/nodes/${nodeId}/versions`)).json.items as {
    versionId: string | null;
  }[];

// --- Demandes de l'éditeur. ---

const sized = (value: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(value.length);
  return Buffer.concat([head, value]);
};

/** En-têtes de preuve, comme Collabora les pose. */
function proofHeaders(path: string, token: string, key: KeyObject = collabora.privateKey) {
  const ticks = BigInt(Date.now()) * 10_000n + 621_355_968_000_000_000n;
  const stamp = Buffer.alloc(8);
  stamp.writeBigInt64BE(ticks);
  const message = Buffer.concat([
    sized(Buffer.from(token)),
    sized(Buffer.from(`${WOPI_URL}${path}`.toUpperCase())),
    sized(stamp),
  ]);
  const proof = sign('sha256', message, key).toString('base64');
  return { 'x-wopi-proof': proof, 'x-wopi-proofold': proof, 'x-wopi-timestamp': String(ticks) };
}

interface WopiCall {
  method: 'GET' | 'POST';
  contents?: boolean;
  headers?: Record<string, string>;
  payload?: Buffer;
}

function prepare(nodeId: string, token: string, call: WopiCall, key?: KeyObject) {
  const path = `/wopi/files/${nodeId}${call.contents === true ? '/contents' : ''}?access_token=${token}&access_token_ttl=0`;
  return {
    path,
    headers: {
      authorization: `Bearer ${token}`,
      ...proofHeaders(path, token, key),
      ...call.headers,
    },
  };
}

function wopi(
  file: { nodeId: string; token: string },
  call: WopiCall,
  opts: { key?: KeyObject; target?: FastifyInstance } = {},
) {
  const { path, headers } = prepare(file.nodeId, file.token, call, opts.key);
  return (opts.target ?? app).inject({
    method: call.method,
    url: path,
    headers,
    ...(call.payload === undefined ? {} : { payload: call.payload }),
  });
}

const INFO: WopiCall = { method: 'GET' };
const GET: WopiCall = { method: 'GET', contents: true };
const operation = (name: string, lock?: string, extra: Record<string, string> = {}): WopiCall => ({
  method: 'POST',
  headers: {
    'x-wopi-override': name,
    ...(lock === undefined ? {} : { 'x-wopi-lock': lock }),
    ...extra,
  },
});
const put = (lock: string | undefined, payload: Buffer): WopiCall => ({
  ...operation('PUT', lock),
  contents: true,
  payload,
});

/** Chaque ligne du tableau des routes ; aucune ne change rien si elle est refusée. */
const everyOperation = (): [string, WopiCall][] => [
  ['CheckFileInfo', INFO],
  ['GetFile', GET],
  ['PutFile', put('L', docx())],
  ['LOCK', operation('LOCK', 'L')],
  ['UnlockAndRelock', operation('LOCK', 'L2', { 'x-wopi-oldlock': 'L' })],
  ['REFRESH_LOCK', operation('REFRESH_LOCK', 'L')],
  ['GET_LOCK', operation('GET_LOCK')],
  ['UNLOCK', operation('UNLOCK', 'L')],
];

/** Rien ne reste d'un enregistrement refusé : ni réserve, ni objet S3 sans contenu enregistré. */
async function expectClean(tenant: string): Promise<void> {
  const { rows } = await mdb.env.superuser.query<{ reserved: string; uploads: number }>(
    `select reserved_bytes::text as reserved,
            (select count(*)::int from drive.uploads where tenant_id = $1 and edit) as uploads
       from drive.usage where tenant_id = $1`,
    [tenant],
  );
  expect(rows).toEqual([{ reserved: '0', uploads: 0 }]);
  const known = await mdb.env.superuser.query<{ id: string }>(
    `select blob_id::text as id from drive.blobs where tenant_id = $1
     union select jsonb_array_elements_text(payload->'blobIds') from drive.outbox where tenant_id = $1`,
    [tenant],
  );
  const ids = new Set(known.rows.map((k) => blobKey(tenant, k.id)));
  for (const key of writtenKeys) {
    if (!key.startsWith(`t/${tenant}/`) || ids.has(key)) continue;
    await expect(storage.get(key)).rejects.toThrow(BlobNotFoundError);
  }
}

describe('opening the editor', () => {
  it('answers the editor page, a token and its expiry in milliseconds', async () => {
    const { nodeId } = await open();
    const { status, json } = await api(alice, 'POST', `/drive/nodes/${nodeId}/edit`);
    expect(status).toBe(200);
    expect(Object.keys(json).sort()).toEqual(['accessToken', 'accessTokenTtl', 'action']);
    const source = encodeURIComponent(`${WOPI_URL}/wopi/files/${nodeId}`);
    expect(json.action).toBe(
      `https://office.newgate.test/browser/38e5d6ebeb/cool.html?WOPISrc=${source}`,
    );
    const hours = ((json.accessTokenTtl as number) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThan(8.1);
    expect((await api(alice, 'GET', '/drive/usage')).json.officeEnabled).toBe(true);
  });

  it('tells until when a lock still holds the file, and only while it lives', async () => {
    const file = await open();
    const edit = () => api(alice, 'POST', `/drive/nodes/${file.nodeId}/edit`);
    expect((await edit()).json).not.toHaveProperty('lockedUntil');
    expect((await wopi(file, operation('LOCK', 'L'))).statusCode).toBe(200);
    const { status, json } = await edit();
    expect(status).toBe(200);
    const until = Date.parse(json.lockedUntil as string);
    expect(new Date(until).toISOString()).toBe(json.lockedUntil);
    expect(Math.abs(until - Date.now() - 30 * 60_000)).toBeLessThan(60_000);
    await mdb.env.superuser.query(
      `update drive.edit_locks set expires_at = now() - interval '1 second' where node_id = $1`,
      [file.nodeId],
    );
    expect((await edit()).json).not.toHaveProperty('lockedUntil');
    const spec = (await app.inject({ url: '/api/v1/openapi.json' })).json<{
      paths: Record<string, { post: { responses: Record<string, unknown> } }>;
    }>();
    const ok = spec.paths['/api/v1/drive/nodes/{nodeId}/edit']?.post.responses['200'];
    expect(JSON.stringify(ok)).toContain('lockedUntil');
  });

  it('answers the same 404 to Bob, to Carol and for an unknown file, lock or not', async () => {
    const file = await open();
    const { nodeId } = file;
    await wopi(file, operation('LOCK', 'L'));
    const answers = await Promise.all([
      api(bob, 'POST', `/drive/nodes/${nodeId}/edit`),
      api(carol, 'POST', `/drive/nodes/${nodeId}/edit`),
      api(alice, 'POST', `/drive/nodes/${newId()}/edit`),
    ]);
    for (const { status, json } of answers) {
      expect({ status, ...json, requestId: '' }).toEqual({
        status: 404,
        type: '/problems/not-found',
        title: 'Ressource introuvable',
        requestId: '',
      });
    }
  });

  it('refuses a file that the editor cannot change', async () => {
    const nodeId = await upload(alice, await rootOf(alice), `${newId()}.txt`, Buffer.from('a'));
    const { status, json } = await api(alice, 'POST', `/drive/nodes/${nodeId}/edit`);
    expect([status, json.type]).toEqual([422, '/problems/not-editable']);
  });

  it('is limited per user, since each call leaves a token open', async () => {
    const target = await build({ ...RELAXED, drive: { editsPerMinute: 2 } });
    try {
      const { nodeId } = await open();
      const edit = (who: Who) => api(who, 'POST', `/drive/nodes/${nodeId}/edit`, { target });
      expect([(await edit(alice)).status, (await edit(alice)).status]).toEqual([200, 200]);
      const refused = await edit(alice);
      expect([refused.status, refused.json.type]).toEqual([429, '/problems/rate-limited']);
      expect((await edit(carol)).status).toBe(404);
    } finally {
      await target.close();
    }
  });

  it('does not exist without an editor, and neither does /wopi', async () => {
    const rest = { ...modules };
    delete rest.office;
    const target = await buildCoreApp({ modules: rest, verifier, logger, limits: RELAXED });
    try {
      const file = await open();
      const { status, json } = await api(alice, 'POST', `/drive/nodes/${file.nodeId}/edit`, {
        target,
      });
      expect([status, json.type]).toEqual([404, '/problems/not-found']);
      expect((await api(alice, 'GET', '/drive/usage', { target })).json.officeEnabled).toBe(false);
      expect((await wopi(file, INFO, { target })).statusCode).toBe(404);
    } finally {
      await target.close();
    }
  });
});

describe('analysis status of the edited content (D-90)', () => {
  const expectProblem = (
    r: { status: number; json: Record<string, unknown> },
    status: number,
    type: string,
  ) => {
    expect([r.status, r.json.type]).toEqual([status, `/problems/${type}`]);
  };

  it('refuses to open an upload still being analysed (409 scan-pending), and one found infected', async () => {
    const root = await rootOf(alice);
    const waiting = await upload(alice, root, `${newId()}.docx`, docx(), { clean: false });
    expectProblem(await api(alice, 'POST', `/drive/nodes/${waiting}/edit`), 409, 'scan-pending');
    await setScan(waiting, 'infected');
    expectProblem(await api(alice, 'POST', `/drive/nodes/${waiting}/edit`), 409, 'file-infected');
  });

  it('opens a content written by the editor while it is still pending, and a blank document', async () => {
    const root = await rootOf(alice);
    const saved = await upload(alice, root, `${newId()}.docx`, docx(), { clean: false });
    await setScan(saved, 'pending', 'editor');
    expect((await api(alice, 'POST', `/drive/nodes/${saved}/edit`)).status).toBe(200);
    const blank = await api(alice, 'POST', `/drive/nodes/${root}/documents`, {
      json: { kind: 'document', name: `Neuf-${newId()}` },
    });
    expect(blank.status).toBe(201);
    expect(
      (await api(alice, 'POST', `/drive/nodes/${blank.json.nodeId as string}/edit`)).status,
    ).toBe(200);
  });

  it('answers 404 to CheckFileInfo, GetFile and PutFile once the content is found infected, token still valid', async () => {
    const file = await open();
    expect((await wopi(file, INFO)).statusCode).toBe(200);
    expect((await wopi(file, operation('LOCK', 'L'))).statusCode).toBe(200);
    await setScan(file.nodeId, 'infected');
    for (const [name, call] of [
      ['CheckFileInfo', INFO],
      ['GetFile', GET],
      ['PutFile', put('L', docx())],
    ] as const) {
      const res = await wopi(file, call);
      expect([name, res.statusCode, res.json<{ type: string }>().type]).toEqual([
        name,
        404,
        '/problems/not-found',
      ]);
    }
  });

  it('serves the content again once it is found clean', async () => {
    const file = await open();
    await setScan(file.nodeId, 'infected');
    expect((await wopi(file, GET)).statusCode).toBe(404);
    await setScan(file.nodeId, 'clean');
    expect((await wopi(file, GET)).statusCode).toBe(200);
  });
});

describe('creating a blank document', () => {
  const create = (who: Who, parentId: string, json: object, target?: FastifyInstance) =>
    api(who, 'POST', `/drive/nodes/${parentId}/documents`, {
      json,
      ...(target === undefined ? {} : { target }),
    });
  const bytesOf = async (who: Who, nodeId: string): Promise<Buffer> => {
    const { url } = (await api(who, 'POST', `/drive/nodes/${nodeId}/download`)).json as {
      url: string;
    };
    return (await app.inject({ method: 'GET', url })).rawPayload;
  };

  it('answers 201 with the file, which can be downloaded and opened in the editor', async () => {
    const root = await rootOf(alice);
    const name = `Nouveau-${newId()}`;
    const { status, json } = await create(alice, root, { kind: 'spreadsheet', name });
    expect(status).toBe(201);
    expect(json).toMatchObject({ kind: 'file', parentId: root, name: `${name}.xlsx` });
    const bytes = await bytesOf(alice, json.nodeId as string);
    expect(json.sizeBytes).toBe(bytes.length);
    expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    const edit = await api(alice, 'POST', `/drive/nodes/${json.nodeId as string}/edit`);
    expect(edit.status).toBe(200);
    expect((await api(alice, 'GET', '/drive/usage')).json.usedBytes).toBeGreaterThan(0);
  });

  it('answers the same 404 to Bob, to Carol and for an unknown or non-folder parent', async () => {
    const root = await rootOf(alice);
    const folder = (
      await api(alice, 'POST', '/drive/folders', { json: { parentId: root, name: `d-${newId()}` } })
    ).json.nodeId as string;
    const file = await upload(alice, folder, `${newId()}.docx`, docx());
    const attempts = [
      create(bob, folder, { kind: 'document', name: 'Intrus' }),
      create(carol, folder, { kind: 'document', name: 'Intrus' }),
      create(alice, newId(), { kind: 'document', name: 'Intrus' }),
      create(alice, file, { kind: 'document', name: 'Intrus' }),
    ];
    for (const { status, json } of await Promise.all(attempts)) {
      expect({ status, ...json, requestId: '' }).toEqual({
        status: 404,
        type: '/problems/not-found',
        title: 'Ressource introuvable',
        requestId: '',
      });
    }
    const children = (await api(alice, 'GET', `/drive/nodes/${folder}/children`)).json.items as {
      name: string;
    }[];
    expect(children.map((c) => c.name)).toEqual([expect.stringMatching(/\.docx$/) as string]);
  });

  it('maps its refusals to the problems of an upload', async () => {
    const root = await rootOf(alice);
    const name = `Pris-${newId()}`;
    expect((await create(alice, root, { kind: 'document', name })).status).toBe(201);
    const refusals: [object, number, string][] = [
      [{ kind: 'document', name: name.toUpperCase() }, 409, 'name-taken'],
      [{ kind: 'document', name: 'a/b' }, 400, 'invalid-name'],
      [{ kind: 'document', name: 'fin.' }, 400, 'invalid-name'],
      [{ kind: 'document', name: 'x'.repeat(251) }, 400, 'invalid-name'],
      [{ kind: 'drawing', name: 'x' }, 400, 'validation-failed'],
      [{ kind: 'document' }, 400, 'validation-failed'],
      [{ kind: 'document', name: 'x', extra: 1 }, 400, 'validation-failed'],
    ];
    for (const [body, status, type] of refusals) {
      const answer = await create(alice, root, body);
      expect([answer.status, answer.json.type]).toEqual([status, `/problems/${type}`]);
    }
  });

  it('is limited per user like the other creations', async () => {
    const target = await build({ ...RELAXED, drive: { uploadsPerMinute: 2 } });
    try {
      const root = await rootOf(alice);
      const make = (who: Who) =>
        create(who, root, { kind: 'presentation', name: `Cours-${newId()}` }, target);
      expect([(await make(alice)).status, (await make(alice)).status]).toEqual([201, 201]);
      const refused = await make(alice);
      expect([refused.status, refused.json.type]).toEqual([429, '/problems/rate-limited']);
      expect((await make(carol)).status).toBe(404);
    } finally {
      await target.close();
    }
  });

  it('does not exist without an editor, and creates nothing', async () => {
    const rest = { ...modules };
    delete rest.office;
    const target = await buildCoreApp({ modules: rest, verifier, logger, limits: RELAXED });
    try {
      const root = await rootOf(alice);
      const name = `Absent-${newId()}`;
      const { status, json } = await create(alice, root, { kind: 'document', name }, target);
      expect([status, json.type]).toEqual([404, '/problems/not-found']);
      const children = (await api(alice, 'GET', `/drive/nodes/${root}/children`)).json.items as {
        name: string;
      }[];
      expect(children.some((c) => c.name.startsWith(name))).toBe(false);
    } finally {
      await target.close();
    }
  });

  it('is described in OpenAPI, and keeps names out of the logs', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' });
    const { paths } = res.json<{ paths: Record<string, unknown> }>();
    expect(Object.keys(paths)).toContain('/api/v1/drive/nodes/{nodeId}/documents');
    const name = `Confidentiel-${newId()}`;
    logLines.length = 0;
    await create(alice, await rootOf(alice), { kind: 'document', name });
    await create(alice, await rootOf(alice), { kind: 'document', name });
    expect(logLines.length).toBeGreaterThan(0);
    expect(logLines.join('\n')).not.toContain(name);
    await expectClean(alice.tenant);
  });
});

describe('an open file', () => {
  it('goes neither to the trash nor back to a version, and says why', async () => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    await wopi(file, put('L', docx()));
    const trash = await api(alice, 'DELETE', `/drive/nodes/${file.nodeId}`);
    expect([trash.status, trash.json.type]).toEqual([409, '/problems/file-in-use']);
    const version = (await versionsOf(alice, file.nodeId))[1]?.versionId ?? '';
    const url = `/drive/nodes/${file.nodeId}/versions/${version}/restore`;
    const restore = await api(alice, 'POST', url);
    expect([restore.status, restore.json.type]).toEqual([409, '/problems/file-in-use']);
    await wopi(file, operation('UNLOCK', 'L'));
    expect((await api(alice, 'POST', url)).status).toBe(200);
  });
});

describe('WOPI operations', () => {
  it('describes the file', async () => {
    const file = await open();
    const res = await wopi(file, INFO);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { user } = (await api(alice, 'GET', '/me')).json as {
      user: { id: string; displayName: string };
    };
    const info = res.json<Record<string, unknown>>();
    expect(info).toEqual({
      BaseFileName: file.name,
      Size: file.bytes.length,
      Version: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      SHA256: createHash('sha256').update(file.bytes).digest('base64'),
      OwnerId: user.id,
      UserId: user.id,
      UserFriendlyName: user.displayName,
      UserCanWrite: true,
      LastModifiedTime: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as string,
      PostMessageOrigin: 'https://app.newgate.test',
      SupportsLocks: true,
      SupportsGetLock: true,
      SupportsUpdate: true,
      UserCanNotWriteRelative: true,
      IsAdminUser: false,
      EnableInsertRemoteImage: false,
    });
  });

  it('reads the content with its version', async () => {
    const file = await open(alice, 200_000);
    const res = await wopi(file, GET);
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(file.bytes)).toBe(true);
    expect(res.headers['content-length']).toBe(String(file.bytes.length));
    expect(res.headers['content-type']).toBe('application/octet-stream');
    const { Version } = (await wopi(file, INFO)).json<{ Version: string }>();
    expect(res.headers['x-wopi-itemversion']).toBe(Version);
  });

  it('locks, saves and unlocks, with a single version for the session', async () => {
    const file = await open();
    expect((await wopi(file, operation('LOCK', 'L'))).statusCode).toBe(200);
    expect((await wopi(file, operation('LOCK', 'L'))).statusCode).toBe(200);
    expect((await wopi(file, operation('REFRESH_LOCK', 'L'))).statusCode).toBe(200);
    expect((await wopi(file, operation('GET_LOCK'))).headers['x-wopi-lock']).toBe('L');
    await wopi(file, put('L', docx()));
    const last = docx(300);
    const saved = await wopi(file, put('L', last));
    expect(saved.statusCode).toBe(200);
    const relock = operation('LOCK', 'L2', { 'x-wopi-oldlock': 'L' });
    const relocked = await wopi(file, relock);
    expect(relocked.statusCode).toBe(200);
    const unlocked = await wopi(file, operation('UNLOCK', 'L2'));
    expect(unlocked.statusCode).toBe(200);
    expect((await wopi(file, operation('GET_LOCK'))).headers['x-wopi-lock']).toBe('');
    expect((await wopi(file, GET)).rawPayload.equals(last)).toBe(true);
    expect(await versionsOf(alice, file.nodeId)).toHaveLength(2);
    // La version du contenu suit chaque opération qui la concerne.
    const { Version } = (await wopi(file, INFO)).json<{ Version: string }>();
    for (const res of [saved, relocked, unlocked]) {
      expect(res.headers['x-wopi-itemversion']).toBe(Version);
    }
  });

  it('tells the date of the saved content, as CheckFileInfo does', async () => {
    const file = await open();
    const before = (await wopi(file, INFO)).json<{ LastModifiedTime: string }>();
    await wopi(file, operation('LOCK', 'L'));
    const saved = await wopi(file, put('L', docx()));
    const { LastModifiedTime } = (await wopi(file, INFO)).json<{ LastModifiedTime: string }>();
    expect(LastModifiedTime).not.toBe(before.LastModifiedTime);
    expect(saved.headers['content-type']).toMatch(/^application\/json/);
    expect(saved.json()).toEqual({ LastModifiedTime });
  });

  it('answers 200 to a save already written, even if the database then fails', async () => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    const bytes = docx();
    // La dernière transaction de l'enregistrement passe ; toute lecture suivante échoue.
    faults.driveAfterPut = 1;
    const saved = await wopi(file, put('L', bytes));
    expect(faults.driveLeft).toBe(0);
    Object.assign(faults, { driveAfterPut: null, driveLeft: null });
    expect((await wopi(file, GET)).rawPayload.equals(bytes)).toBe(true);
    const { Version } = (await wopi(file, INFO)).json<{ Version: string }>();
    expect([saved.statusCode, saved.headers['x-wopi-itemversion']]).toEqual([200, Version]);
  });

  it('answers 409 and the lock in place to another one', async () => {
    const file = await open();
    const conflicts = async (held: string, calls: WopiCall[]) => {
      for (const call of calls) {
        const res = await wopi(file, call);
        expect([call.headers, res.statusCode, res.headers['x-wopi-lock']]).toEqual([
          call.headers,
          409,
          held,
        ]);
      }
    };
    await conflicts('', [
      put(undefined, docx()),
      put('X', docx()),
      operation('UNLOCK', 'X'),
      operation('REFRESH_LOCK', 'X'),
    ]);
    await wopi(file, operation('LOCK', 'L'));
    await conflicts('L', [
      put(undefined, docx()),
      put('X', docx()),
      operation('LOCK', 'X'),
      operation('UNLOCK', 'X'),
      operation('REFRESH_LOCK', 'X'),
      operation('LOCK', 'Y', { 'x-wopi-oldlock': 'X' }),
    ]);
    expect((await wopi(file, GET)).rawPayload.equals(file.bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  // 428 et non 409 : sur un 409 dont la date a changé, Collabora propose d'« abandonner » le texte.
  it('answers 428 to a session overtaken by another one', async () => {
    const file = await open();
    const other = { nodeId: file.nodeId, token: await tokenFor(alice, file.nodeId) };
    const cycle = async (session: { nodeId: string; token: string }, lock: string) => {
      await wopi(session, operation('LOCK', lock));
      const res = await wopi(session, put(lock, docx()));
      await wopi(session, operation('UNLOCK', lock));
      return res;
    };
    expect((await cycle(file, 'A')).statusCode).toBe(200);
    expect((await cycle(other, 'B')).statusCode).toBe(200);
    const stale = await cycle(file, 'C');
    expect([stale.statusCode, stale.headers['x-wopi-lock']]).toEqual([428, undefined]);
    expect(stale.json()).toMatchObject({ type: '/problems/stale-session' });
  });

  it('answers 413 past the quota or past 100 MiB, without reading the content', async () => {
    const { tenancy } = modules;
    if (tenancy === undefined) throw new Error('tenancy absent');
    const small = (await tenancy.createTenant({ kind: 'personal', name: 'Petit', planId: 'free' }))
      .tenantId;
    const eve: Who = { sub: newId(), tenant: small, email: 'eve@perso.test' };
    const file = await open(eve);
    await tenancy.setEntitlementOverrides(parseTenantId(small), { storageGb: 0 });
    await wopi(file, operation('LOCK', 'L'));
    expect((await wopi(file, put('L', docx()))).statusCode).toBe(413);
    // Dit à qui ouvre le document ensuite (O6).
    const again = await api(eve, 'POST', `/drive/nodes/${file.nodeId}/edit`);
    expect(again.json.refusedSave).toBe(true);
    await tenancy.setEntitlementOverrides(parseTenantId(small), { uploadGbPerDay: 0 });
    expect((await wopi(file, put('L', docx()))).statusCode).toBe(413);
    const call = put('L', docx());
    const huge = { 'content-length': String(MAX_EDITABLE_BYTES + 1) };
    const res = await wopi(file, { ...call, headers: { ...call.headers, ...huge } });
    expect(res.statusCode).toBe(413);
    await expectClean(small);
  });

  it('refuses a content that is not a document, a missing lock and a missing length', async () => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    for (const bytes of [Buffer.from('pas un document'), Buffer.alloc(0)]) {
      expect((await wopi(file, put('L', bytes))).statusCode).toBe(422);
    }
    expect((await wopi(file, operation('LOCK'))).statusCode).toBe(400);
    expect((await wopi(file, operation('LOCK', 'x'.repeat(1025)))).statusCode).toBe(400);
    expect((await wopi(file, GET)).rawPayload.equals(file.bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  it('cuts the editor of the one whose access is taken back, without waiting for the next check', async () => {
    // Relecture périodique hors de portée du test : seule la demande de retrait peut couper.
    const target = await build({ ...RELAXED, editorRelay: { recheckMs: 600_000 } });
    try {
      await target.listen({ host: '127.0.0.1', port: 0 });
      const file = await open();
      await mdb.env.superuser.query(
        `update drive.blobs set read_through = true
          where blob_id = (select blob_id from drive.nodes where node_id = $1)`,
        [file.nodeId],
      );
      const { user } = (await api(carol, 'GET', '/me')).json as { user: { id: string } };
      await modules.authz?.writeRelations(parseTenantId(carol.tenant), [
        {
          object: { type: 'drive_node', id: file.nodeId },
          relation: 'editor',
          subject: { type: 'user', id: user.id },
        },
      ]);
      const token = await tokenFor(carol, file.nodeId);
      const source = encodeURIComponent(`${WOPI_URL}/wopi/files/${file.nodeId}`);
      const socket = await new Promise<IncomingMessage['socket']>((resolve, reject) => {
        httpRequest({
          ...{ host: '127.0.0.1', port: (target.server.address() as AddressInfo).port },
          path: `/cool/ws?WOPISrc=${source}&access_token=${token}`,
          headers: { connection: 'Upgrade', upgrade: 'websocket' },
        })
          .on('upgrade', (_, opened) => {
            resolve(opened);
          })
          .on('response', (res) => {
            reject(new Error(`refusé : ${String(res.statusCode)}`));
          })
          .on('error', reject)
          .end();
      });
      let heard = '';
      const cut = new Promise<void>((resolve) => socket.on('close', resolve));
      socket.on('data', (chunk: Buffer) => (heard += chunk.toString('latin1')));
      await api(alice, 'GET', '/me', { target });
      expect(heard).toBe('');
      const withdrawal = await api(
        ...([alice, 'DELETE', `/drive/nodes/${file.nodeId}/shares/user/${user.id}`] as const),
        { target },
      );
      expect(withdrawal.status).toBe(204);
      await cut;
      expect(heard).toContain('kind=accessrevoked');
    } finally {
      await target.close();
    }
  });

  it('counts the transfers in the gate shared with the drive', async () => {
    const target = await build({ ...RELAXED, drive: { transfersGlobal: 1, transfersPerUser: 1 } });
    try {
      const file = await open();
      await wopi(file, operation('LOCK', 'L'));
      const held = holdStorage();
      const saving = wopi(file, put('L', docx()), { target });
      await held.reached;
      const busy = await wopi(file, GET, { target });
      expect([busy.statusCode, busy.headers['retry-after']]).toEqual([503, '5']);
      expect((await wopi(file, INFO, { target })).statusCode).toBe(200);
      held.open();
      expect((await saving).statusCode).toBe(200);
      expect((await wopi(file, GET, { target })).statusCode).toBe(200);
      expect((await wopi(file, GET, { target })).statusCode).toBe(200);
    } finally {
      await target.close();
    }
  });
});

/** Retient les écritures S3 : `reached` quand la première arrive, `open` pour les laisser passer. */
function holdStorage() {
  let open = (): void => undefined;
  let reach = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (reach = resolve));
  gate = { opened, open, reached: reach };
  return { reached, open };
}

describe('what /wopi refuses', () => {
  it('answers the same 404 to a token of Bob, of Carol or of another file, on every line', async () => {
    const file = await open();
    const [ofBob, ofCarol, ofAlice] = [await open(bob), await open(carol), await open(alice)];
    await wopi(file, operation('LOCK', 'L'));
    const seen = new Set<string>();
    for (const [name, call] of everyOperation()) {
      for (const target of [
        { nodeId: file.nodeId, token: ofBob.token },
        { nodeId: file.nodeId, token: ofCarol.token },
        { nodeId: file.nodeId, token: ofAlice.token },
        // Jeton valable d'Alice, sur un fichier de Bob, puis sur un identifiant inexistant.
        { nodeId: ofBob.nodeId, token: file.token },
        { nodeId: newId(), token: file.token },
        { nodeId: file.nodeId, token: `${alice.tenant}.${'A'.repeat(43)}` },
        { nodeId: file.nodeId, token: 'INVALID' },
      ]) {
        const res = await wopi(target, call);
        expect([name, res.statusCode]).toEqual([name, 404]);
        const headers = { ...res.headers, 'x-request-id': '', date: '' };
        seen.add(JSON.stringify([headers, { ...res.json<object>(), requestId: '' }]));
      }
    }
    expect([...seen]).toHaveLength(1);
    // Témoin : avec le bon jeton, aucune de ces opérations n'est un 404.
    for (const [name, call] of everyOperation()) {
      expect([name, (await wopi(file, call)).statusCode]).not.toEqual([name, 404]);
    }
  });

  it('answers 500 without a valid proof, before any reading of the database', async () => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    transactions = 0;
    for (const [name, call] of everyOperation()) {
      const forged = await wopi(file, call, { key: stranger.privateKey });
      const { path, headers } = prepare(file.nodeId, file.token, call);
      const unsigned = { ...headers, 'x-wopi-proof': '', 'x-wopi-proofold': '' };
      const absent = await app.inject({ method: call.method, url: path, headers: unsigned });
      for (const res of [forged, absent]) {
        expect([name, res.statusCode]).toEqual([name, 500]);
        expect({ ...res.json<object>(), requestId: '' }).toEqual({
          type: '/problems/internal-error',
          title: 'Erreur interne',
          status: 500,
          requestId: '',
        });
      }
    }
    expect(transactions).toBe(0);
  });

  it('gives nothing to a signed request without a token, with two, or with another bearer', async () => {
    const file = await open();
    const base = `/wopi/files/${file.nodeId}`;
    const refused = async (path: string, token: string, authorization?: string) => {
      const res = await app.inject({
        url: path,
        headers: {
          ...proofHeaders(path, token),
          ...(authorization === undefined ? {} : { authorization }),
        },
      });
      expect([path, res.statusCode]).toEqual([path, 404]);
    };
    const { token } = file;
    await refused(base, '');
    await refused(base, token, `Bearer ${token}`);
    await refused(`${base}?access_token=`, '');
    await refused(`${base}?access_token=${token}&access_token=${token}`, token);
    await refused(`${base}?access_token=${token}&access%5Ftoken=x`, token);
    await refused(`${base}?access_token=${token}`, token, 'Bearer autre');
    await refused(`${base}?access_token=${token}`, token, `Basic ${token}`);
    // Témoin : sans en-tête Authorization, l'adresse suffit.
    const path = `${base}?access_token=${token}`;
    expect((await app.inject({ url: path, headers: proofHeaders(path, token) })).statusCode).toBe(
      200,
    );
  });

  it('checks the configured address, whatever the Host says', async () => {
    const file = await open();
    const { path, headers } = prepare(file.nodeId, file.token, INFO);
    const spoofed = { host: 'evil.test', 'x-forwarded-host': 'evil.test' };
    const res = await app.inject({ url: path, headers: { ...headers, ...spoofed } });
    expect(res.statusCode).toBe(200);
    // Signée pour une autre adresse : même jeton, même hôte, requête différente.
    const other = await app.inject({ url: `${path}&x=1`, headers });
    expect(other.statusCode).toBe(500);
  });

  it('knows only the routes, methods and operations of the table, even signed', async () => {
    const file = await open();
    const call = async (method: string, path: string, headers: Record<string, string> = {}) => {
      const url = `${path}?access_token=${file.token}`;
      const res = await app.inject({
        method: method as 'GET',
        url,
        headers: { ...proofHeaders(url, file.token), ...headers },
      });
      return res.statusCode;
    };
    const base = `/wopi/files/${file.nodeId}`;
    for (const [method, path] of [
      ['HEAD', base],
      ['HEAD', `${base}/contents`],
      ['PUT', base],
      ['PUT', `${base}/contents`],
      ['DELETE', base],
      ['PATCH', base],
      ['OPTIONS', base],
      ['GET', '/wopi'],
      ['GET', '/wopi/'],
      ['GET', '/wopi/files'],
      ['GET', `${base}/`],
      ['GET', `${base}/ancestry`],
      ['GET', `${base}/contents/x`],
      ['GET', '/wopi/settings'],
      ['GET', '/wopi/containers/x'],
      ['GET', `/api/v1${base}`],
    ] as const) {
      const status = await call(method, path);
      // Sous /api/v1, l'absence de jeton Keycloak passe avant l'absence de route.
      expect([method, path, status]).toEqual([
        method,
        path,
        path.startsWith('/api') ? status : 404,
      ]);
      expect(status).toBeGreaterThanOrEqual(400);
    }
    for (const name of ['PUT_RELATIVE', 'RENAME_FILE', 'DELETE', 'PUT_USER_INFO', 'PUT', 'lock']) {
      expect([name, await call('POST', base, { 'x-wopi-override': name })]).toEqual([name, 501]);
    }
    expect(await call('POST', base)).toBe(501);
    for (const name of ['LOCK', 'PUT_RELATIVE']) {
      expect(await call('POST', `${base}/contents`, { 'x-wopi-override': name })).toBe(501);
    }
  });

  it('is absent from the OpenAPI description', async () => {
    const res = await app.inject({ url: '/api/v1/openapi.json' });
    const { paths } = res.json<{ paths: Record<string, unknown> }>();
    expect(Object.keys(paths)).toContain('/api/v1/drive/nodes/{nodeId}/edit');
    expect(res.body).not.toContain('wopi');
  });

  it('reads the discovery once for a hundred false proofs, even when it fails', async () => {
    const file = await open();
    // Le compte d'une minute est celui du processus : une appli neuve par cas.
    for (const published of [discovery.published, null]) {
      const target = await build();
      try {
        discovery.published = published;
        discovery.cached = null;
        discovery.reads = 0;
        for (let i = 0; i < 100; i += 1) {
          const res = await wopi(file, INFO, { target, key: stranger.privateKey });
          expect(res.statusCode).toBe(500);
        }
        expect(discovery.reads).toBe(1);
      } finally {
        await target.close();
      }
    }
  });

  it('accepts the request that follows a change of key', async () => {
    const target = await build();
    try {
      const file = await open();
      expect((await wopi(file, INFO, { target })).statusCode).toBe(200);
      const next = keyPair();
      discovery.published = proofKeysOf(next.publicKey);
      expect((await wopi(file, INFO, { target, key: next.privateKey })).statusCode).toBe(200);
      expect((await wopi(file, INFO, { target })).statusCode).toBe(500);
    } finally {
      await target.close();
    }
  });

  it('lets unknown tokens, even signed, take nothing from the other sessions', async () => {
    // Toutes ces demandes viennent de la même adresse : celle de Collabora.
    const target = await build(DEFAULT_CORE_LIMITS);
    try {
      const file = await open();
      await wopi(file, operation('LOCK', 'L'), { target });
      const statuses = new Map<number, number>();
      for (let i = 0; i <= DEFAULT_CORE_LIMITS.perIpPerMinute; i += 1) {
        const token = `${alice.tenant}.${randomBytes(32).toString('base64url')}`;
        const { statusCode } = await wopi({ nodeId: file.nodeId, token }, INFO, { target });
        statuses.set(statusCode, (statuses.get(statusCode) ?? 0) + 1);
      }
      expect([...statuses.keys()]).toEqual([404]);
      expect((await wopi(file, put('L', docx()), { target })).statusCode).toBe(200);
    } finally {
      await target.close();
    }
  }, 60_000);

  it('limits each session apart, on all its operations', async () => {
    const target = await build({ ...RELAXED, wopi: { perTokenPerMinute: 3 } });
    try {
      const file = await open();
      const other = { nodeId: file.nodeId, token: await tokenFor(alice, file.nodeId) };
      // Un autre fichier et un jeton refusé ne comptent pas pour la session.
      expect((await wopi({ ...file, nodeId: newId() }, INFO, { target })).statusCode).toBe(404);
      for (const call of [INFO, operation('LOCK', 'L'), GET]) {
        expect((await wopi(file, call, { target })).statusCode).toBe(200);
      }
      for (const [name, call] of everyOperation()) {
        const res = await wopi(file, call, { target });
        expect([name, res.statusCode]).toEqual([name, 429]);
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      }
      expect((await wopi(other, INFO, { target })).statusCode).toBe(200);
      expect((await wopi(await open(carol), INFO, { target })).statusCode).toBe(200);
    } finally {
      await target.close();
    }
  });

  it('writes the reason of a refusal in the logs, since the editor no longer does', async () => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    logLines.length = 0;
    await wopi(file, put('autre', docx()));
    await wopi(file, put('L', Buffer.from('pas un document')));
    await wopi(file, operation('PUT_RELATIVE'));
    await wopi({ ...file, nodeId: newId() }, INFO);
    await wopi(file, INFO);
    const refusals = logLines
      .map((line) => JSON.parse(line) as { msg: string; slug?: string; status?: number })
      .filter(({ msg }) => msg === 'demande WOPI refusée');
    expect(refusals.map(({ status, slug }) => [status, slug])).toEqual([
      [409, 'lock-mismatch'],
      [422, 'not-editable'],
      [501, 'not-implemented'],
      [404, 'not-found'],
    ]);
  });

  it.each([
    ['refuse', GET],
    ['refuse', put('L', docx())],
    ['cut', GET],
  ] as const)('keeps tokens and names out of the logs when S3 fails (%s)', async (fault, call) => {
    const file = await open();
    await wopi(file, operation('LOCK', 'L'));
    logLines.length = 0;
    faults.storage = fault;
    // Coupée en cours d'envoi, la réponse n'arrive pas entière : le client voit une erreur.
    const res = await wopi(file, call).catch(() => null);
    if (fault === 'refuse') expect(res?.statusCode).toBe(500);
    await vi.waitFor(() => {
      expect(logLines.join('\n')).toContain(`/wopi/files/${file.nodeId}/contents`);
    });
    expectNoSecret(file);
    faults.storage = null;
    expect((await wopi(file, GET)).rawPayload.equals(file.bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  function expectNoSecret(file: Opened): void {
    const logs = logLines.join('\n');
    const hash = createHash('sha256').update(file.token).digest('hex');
    for (const secret of [file.token, file.token.split('.')[1] ?? '', hash, file.name, 'secret-']) {
      expect(logs.includes(secret), 'secret dans le journal').toBe(false);
    }
  }

  it('keeps tokens and names out of the logs, at the trace level', async () => {
    const file = await open();
    for (const [, call] of everyOperation()) await wopi(file, call);
    await wopi(file, put('autre', docx()));
    await wopi(file, INFO, { key: stranger.privateKey });
    await wopi({ ...file, nodeId: newId() }, INFO);
    discovery.published = null;
    discovery.cached = null;
    await wopi(file, INFO, { key: stranger.privateKey });
    expect(logLines.join('\n')).toContain(`/wopi/files/${file.nodeId}/contents`);
    expectNoSecret(file);
  });
});

describe('interrupted saves, on a real connection', () => {
  let target: FastifyInstance;
  /** Délais par défaut : seule la coupure de la connexion peut y arrêter un enregistrement. */
  let patient: FastifyInstance;

  beforeAll(async () => {
    const drive = { transfersGlobal: 1 };
    target = await build({
      ...RELAXED,
      drive,
      wopi: { receiveTimeoutMs: 1_500, startTimeoutMs: 1_000 },
    });
    patient = await build({ ...RELAXED, drive });
    for (const server of [target, patient]) await server.listen({ host: '127.0.0.1', port: 0 });
  });

  afterAll(async () => {
    await Promise.all([target.close(), patient.close()]);
  });

  /** PutFile envoyé par morceaux : le corps annoncé fait `size` octets. */
  function send(file: Opened, lock: string, size: number, server = target) {
    const { port } = server.server.address() as AddressInfo;
    const { path, headers } = prepare(file.nodeId, file.token, put(lock, Buffer.alloc(0)));
    const req: ClientRequest = httpRequest({
      ...{ host: '127.0.0.1', port, path, method: 'POST' },
      headers: { ...headers, 'content-length': String(size) },
    });
    const response = new Promise<IncomingMessage | null>((resolve) => {
      req.on('response', (res) => {
        res.resume();
        resolve(res);
      });
      req.on('error', () => {
        resolve(null);
      });
    });
    const closed = new Promise<void>((resolve) => {
      req.once('close', () => {
        resolve();
      });
    });
    return { req, response, closed };
  }

  const locked = async (size?: number) => {
    const file = await open(alice, size);
    await wopi(file, operation('LOCK', 'L'));
    return file;
  };
  const current = async (file: Opened) => (await wopi(file, GET)).rawPayload;
  const slotIsFree = (server = target) =>
    vi.waitFor(
      async () => {
        const file = await open();
        expect((await wopi(file, GET, { target: server })).statusCode).toBe(200);
      },
      { timeout: 10_000, interval: 50 },
    );

  it('cuts a content that no longer arrives, and leaves nothing of it', async () => {
    const file = await locked();
    const { req, response } = send(file, 'L', 10_000);
    req.write(docx(5_000));
    const res = await response;
    expect(res?.statusCode).toBe(408);
    req.destroy();
    await slotIsFree();
    expect((await current(file)).equals(file.bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  it('writes nothing for a connection lost during the content', async () => {
    const file = await locked();
    const held = holdStorage();
    const { req } = send(file, 'L', 10_000);
    req.write(docx(5_000));
    await held.reached;
    req.destroy();
    held.open();
    await slotIsFree();
    expect((await current(file)).equals(file.bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  /** Tient les jetons : la première transaction de l'enregistrement attend, sans numéro d'ordre. */
  async function holdTokens() {
    const pg = await mdb.env.superuser.connect();
    await pg.query('begin');
    await pg.query('lock table drive.edit_tokens in access exclusive mode');
    return {
      waiting: () =>
        vi.waitFor(
          async () => {
            const { rows: blocked } = await mdb.env.superuser.query(
              `select 1 from pg_locks where not granted and relation = 'drive.edit_tokens'::regclass`,
            );
            expect(blocked.length).toBeGreaterThan(0);
          },
          { timeout: 5_000, interval: 10 },
        ),
      release: async () => {
        await pg.query('rollback');
        pg.release();
      },
    };
  }

  // 400 Ko tiennent dans les tampons du noyau, pas dans ceux de Node : sans lire le corps, core ne
  // voit pas la connexion se fermer. Le délai de départ prend alors le relais.
  it.each([
    ['small', 100, 'patient'],
    ['larger than the buffers of Node', 400_000, 'target'],
  ])('writes nothing for a request dropped before its turn (%s)', async (_name, size, which) => {
    const server = which === 'patient' ? patient : target;
    const file = await locked();
    let turn: Awaited<ReturnType<typeof holdTokens>> | undefined;
    // Le jeton est lu avant l'enregistrement : on ne bloque qu'à partir de là.
    const held = beforeSave(async () => {
      turn = await holdTokens();
    });
    const { req, closed } = send(file, 'L', size, server);
    try {
      req.end(docx(size));
      await held;
      await turn?.waiting();
      req.destroy();
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 1_200));
    } finally {
      await turn?.release();
    }
    await slotIsFree(server);
    expect((await current(file)).equals(file.bytes)).toBe(true);
    expect(await versionsOf(alice, file.nodeId)).toHaveLength(1);
    await expectClean(alice.tenant);
  });

  it('keeps the slot until a save started is over, even without its client', async () => {
    const file = await locked();
    const other = await open();
    const held = holdStorage();
    const bytes = docx();
    const { req, closed } = send(file, 'L', bytes.length);
    req.end(bytes);
    await held.reached;
    req.destroy();
    await closed;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await wopi(other, GET, { target })).statusCode).toBe(503);
    held.open();
    await slotIsFree();
    // Son numéro d'ordre est pris : il va au bout.
    expect((await current(file)).equals(bytes)).toBe(true);
    await expectClean(alice.tenant);
  });

  it('tells the conflict to an editor that is still sending a large content', async () => {
    const file = await locked();
    const bytes = docx(20 * 2 ** 20);
    const { req, response } = send(file, 'X', bytes.length);
    req.end(bytes);
    const res = await response;
    expect([res?.statusCode, res?.headers['x-wopi-lock']]).toEqual([409, 'L']);
    await slotIsFree();
  });

  /** Intercepte le prochain enregistrement, juste avant qu'il commence. */
  function beforeSave(fn: () => Promise<void>): Promise<void> {
    const office = modules.office?.api;
    if (office === undefined) throw new Error('éditeur absent');
    const original = office.save.bind(office);
    return new Promise((resolve, reject) => {
      vi.spyOn(office, 'save').mockImplementationOnce(async (...args) => {
        await fn().then(resolve, reject);
        return original(...args);
      });
    });
  }
});
