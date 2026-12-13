// Vérifie que chaque service de la pile de développement répond (pnpm dev:infra:check).
import { randomBytes } from 'node:crypto';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import pg from 'pg';
import { fetch } from 'undici';
import { loadCoreConfig, startCore } from '@newgate/core';
import { createLogger, createOutboxRelay, databaseInvariantViolations } from '@newgate/platform';
import { createWorker, HANDLERS } from '@newgate/worker';
import { type Check, runChecks } from './checks.ts';
import { CORE_MODULES } from './modules.ts';
import {
  caddyRootCa,
  dev,
  devAppEnv,
  localhostLookup,
  modulePasswords,
  postgresUrl,
  publicUrl,
  REALM_ISSUER,
} from './dev-env.ts';
import { closeDevAgent, devAgent as httpsAgent, devFetch } from './http.ts';
import { DEV_OFFICE, officeProbes, officeStarted } from './office.ts';
import { autoconfigProbes, DEV_STALWART, davProbes, signDerivedToken } from './stalwart.ts';

/** Client réservé au realm de développement (password grant) : n'existe nulle part ailleurs. */
const DEVTOOLS = { id: 'newgate-devtools', secret: 'dev-devtools-secret' };
const ALICE = { username: 'alice@acme.test', password: 'dev-alice-password' };
const BOB = { username: 'bob@globex.test', password: 'dev-bob-password' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Première ligne reçue en TLS implicite, certificat vérifié contre la CA de Caddy, comme un client de mail. */
function tlsBanner(servername: string, port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ host: '127.0.0.1', port, servername, ca: caddyRootCa() });
    socket.setTimeout(5000, () =>
      socket.destroy(new Error(`port ${String(port)} : délai dépassé`)),
    );
    socket.once('error', reject);
    socket.once('data', (data: Buffer) => {
      resolve(data.toString('utf8').split('\r\n')[0] ?? '');
      socket.destroy();
    });
  });
}

/**
 * Statut d'une requête GET envoyée avec son chemin tel quel : `fetch` et `URL` normalisent
 * `..` et `%2e%2e`, ce qui masquerait un contournement de la liste blanche (T8).
 */
function rawStatus(url: string): Promise<number> {
  const match = /^https:\/\/([^/:]+)(?::(\d+))?(\/.*)$/.exec(url);
  if (!match) return Promise.reject(new Error(`URL non prise en charge : ${url}`));
  const [, host = '', port = '443', path = '/'] = match;
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      { host, port: Number(port), path, method: 'GET', ca: caddyRootCa(), lookup: localhostLookup },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`${url} : délai dépassé`)));
    req.end();
  });
}

/** Statut de l'ouverture d'une WebSocket (101 si elle est acceptée), refermée aussitôt. */
function websocketStatus(hostname: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      ...{ host: hostname, port: Number(dev.httpsPort), path },
      ...{ ca: caddyRootCa(), lookup: localhostLookup },
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        origin: publicUrl('office', ''),
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error(`${path} : délai dépassé`)));
    req.end();
  });
}

/** Empreinte de version de l'éditeur, présente dans toutes ses adresses, lue dans sa découverte. */
async function officeVersion(): Promise<string> {
  const discovery = await getText(`${DEV_OFFICE.internalUrl}/hosting/discovery`);
  if (!discovery.includes('<proof-key')) throw new Error('découverte sans clé de preuve');
  const edit = [...discovery.matchAll(/<action\b[^>]*>/g)].find(
    ([tag]) => tag.includes('ext="docx"') && tag.includes('name="edit"'),
  )?.[0];
  const prefix = `${DEV_OFFICE.site.publicHost}/browser/`;
  const version = new RegExp(`urlsrc="https://${prefix}([0-9a-f]+)/cool\\.html`).exec(
    edit ?? '',
  )?.[1];
  if (version === undefined)
    throw new Error(`édition des .docx non annoncée : ${edit ?? 'absente'}`);
  return version;
}

const STALWART_URL = `http://${DEV_STALWART.httpBind}`;

async function getText(url: string): Promise<string> {
  const response = await fetch(url, { dispatcher: httpsAgent() });
  const body = await response.text();
  if (!response.ok) throw new Error(`${url} → HTTP ${String(response.status)}`);
  return body;
}

/** Password grant sur le realm de dev ; renvoie le corps JSON et le statut HTTP. */
async function passwordGrant(
  client: { id: string; secret?: string },
  user: { username: string; password: string },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const form = new URLSearchParams({
    grant_type: 'password',
    client_id: client.id,
    username: user.username,
    password: user.password,
    scope: 'openid',
  });
  if (client.secret !== undefined) form.set('client_secret', client.secret);
  const response = await fetch(`${REALM_ISSUER}/protocol/openid-connect/token`, {
    method: 'POST',
    body: form,
    dispatcher: httpsAgent(),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Claims d'un jeton, sans vérifier la signature : réservé aux vérifications de dev. */
function decodeClaims(accessToken: unknown): Record<string, unknown> {
  if (typeof accessToken !== 'string') throw new Error('pas de access_token');
  const payload = accessToken.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
}

/** Jeton d'accès d'un utilisateur de démonstration (client newgate-devtools). */
async function accessToken(user: { username: string; password: string }): Promise<string> {
  const { status, body } = await passwordGrant(DEVTOOLS, user);
  if (status !== 200 || typeof body.access_token !== 'string') {
    throw new Error(`HTTP ${String(status)} ${JSON.stringify(body)}`);
  }
  return body.access_token;
}

/** Le claim tenant_id du jeton d'un utilisateur ; erreur explicite s'il manque. */
async function tenantOf(user: { username: string; password: string }): Promise<string> {
  const tenant = decodeClaims(await accessToken(user)).tenant_id;
  if (typeof tenant !== 'string' || !UUID.test(tenant)) {
    throw new Error(`${user.username} : tenant_id absent ou invalide (lancer pnpm db:seed)`);
  }
  return tenant;
}

/** Organisations du claim `organization` (liste d'alias ou objet indexé par alias). Signature non vérifiée : check de dev. */
function tokenOrganizations(accessToken: unknown): string[] {
  const org = decodeClaims(accessToken).organization;
  if (Array.isArray(org)) return org.map(String);
  if (org !== null && typeof org === 'object') return Object.keys(org);
  throw new Error('claim organization absent');
}

function userTokenCheck(
  username: string,
  password: string,
  expected: string,
  other: string,
): Check {
  return {
    name: `keycloak: ${username.split('@')[0] ?? ''} gets a token for organization ${expected}`,
    run: async () => {
      const { status, body } = await passwordGrant(DEVTOOLS, { username, password });
      if (status !== 200) throw new Error(`HTTP ${String(status)} ${JSON.stringify(body)}`);
      const orgs = tokenOrganizations(body.access_token);
      if (!orgs.includes(expected) || orgs.includes(other)) {
        throw new Error(`organisations du jeton : ${JSON.stringify(orgs)}`);
      }
    },
  };
}

async function withOwner<R>(fn: (client: pg.Client) => Promise<R>): Promise<R> {
  const client = new pg.Client({
    connectionString: postgresUrl('newgate_owner', dev.postgres.ownerPassword),
    connectionTimeoutMillis: 3000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Envoie des commandes RESP brutes et renvoie la réponse complète (au plus 3 s). */
function valkey(commands: readonly (readonly string[])[]): Promise<string> {
  const payload = commands
    .map(
      (args) =>
        `*${String(args.length)}\r\n${args.map((a) => `$${String(Buffer.byteLength(a))}\r\n${a}\r\n`).join('')}`,
    )
    .join('');
  return new Promise((resolve, reject) => {
    const socket = connect({ host: dev.valkey.host, port: dev.valkey.port });
    let reply = '';
    socket.setTimeout(3000, () => socket.destroy(new Error('valkey : délai dépassé')));
    socket.on('connect', () => {
      socket.write(payload);
    });
    socket.on('data', (chunk) => {
      reply += chunk.toString('utf8');
      if (reply.split('\r\n').length > commands.length) socket.end();
    });
    socket.on('error', reject);
    socket.on('close', () => {
      resolve(reply);
    });
  });
}

const checks: Check[] = [
  {
    name: 'postgres: owner connects and is not superuser',
    run: () =>
      withOwner(async (c) => {
        const { rows } = await c.query<{ who: string; su: boolean; bypass: boolean }>(
          'select current_user as who, rolsuper as su, rolbypassrls as bypass from pg_roles where rolname = current_user',
        );
        const row = rows[0];
        if (row?.who !== 'newgate_owner' || row.su || row.bypass) {
          throw new Error(`rôle inattendu : ${JSON.stringify(row)}`);
        }
      }),
  },
  {
    name: 'postgres: keycloak database exists',
    run: () =>
      withOwner(async (c) => {
        const { rowCount } = await c.query(`select 1 from pg_database where datname = 'keycloak'`);
        if (rowCount !== 1) throw new Error('base keycloak absente');
      }),
  },
  {
    name: 'postgres: modules provisioned and migrated',
    run: () =>
      withOwner(async (c) => {
        const { rows } = await c.query<{ missing: string[] }>(
          `select array(
             select x from unnest($1::text[]) x
              where not exists (select 1 from pg_namespace where nspname = x)
                 or not exists (select 1 from pg_roles where rolname = 'ng_' || x)
                 or not exists (select 1 from pg_roles where rolname = 'ngr_' || x)
           ) as missing`,
          [CORE_MODULES.map((m) => m.module)],
        );
        const missing = rows[0]?.missing ?? [];
        if (missing.length > 0)
          throw new Error(`modules absents : ${missing.join(', ')} (pnpm db:migrate)`);
        const violations = await databaseInvariantViolations(c);
        if (violations.length > 0) throw new Error(`état refusé : ${violations.join(', ')}`);
      }),
  },
  {
    name: 'valkey: PING → PONG',
    run: async () => {
      const reply = await valkey([['AUTH', dev.valkey.password], ['PING']]);
      if (reply !== '+OK\r\n+PONG\r\n')
        throw new Error(`réponse inattendue : ${JSON.stringify(reply)}`);
    },
  },
  {
    name: 'caddy: https://newgate.localhost serves the placeholder',
    run: async () => {
      if (!(await getText(publicUrl(''))).includes('Code source')) {
        throw new Error('lien « Code source » absent de la page');
      }
    },
  },
  {
    name: 'caddy: /api is routed to core',
    run: async () => {
      // core lancé (pnpm dev:core) → 401 de core ; arrêté → 503 de Caddy. Jamais la page de l'interface.
      const response = await fetch(publicUrl('', '/api/v1/me'), { dispatcher: httpsAgent() });
      const type = response.headers.get('content-type') ?? '';
      const body = await response.text();
      if (![401, 503].includes(response.status) || !type.startsWith('application/problem+json')) {
        throw new Error(`HTTP ${String(response.status)} ${type} ${body.slice(0, 120)}`);
      }
      if (response.headers.get('cache-control') !== 'no-store') {
        throw new Error('réponse de /api sans cache-control: no-store');
      }
    },
  },
  {
    name: 'stalwart: issuer documents on loopback HTTP, public key only (D-69)',
    run: async () => {
      const discovery = (await (
        await fetch(`${DEV_STALWART.issuerUrl}/.well-known/openid-configuration`)
      ).json()) as { issuer?: string; jwks_uri?: string };
      if (discovery.issuer !== DEV_STALWART.issuerUrl) {
        throw new Error(`issuer ${String(discovery.issuer)}`);
      }
      const jwks = await (await fetch(String(discovery.jwks_uri))).text();
      if (!jwks.includes('"keys"') || jwks.includes('"d"')) throw new Error(`JWKS : ${jwks}`);
      // T16 : jamais sur un hôte HTTPS de la pile (la page d'attente sert /srv, pas /issuer).
      for (const path of ['/jwks.json', '/issuer/jwks.json', '/.well-known/openid-configuration']) {
        const body = await (await fetch(publicUrl('', path), { dispatcher: httpsAgent() })).text();
        if (body.includes('"keys"') || body.includes('jwks_uri')) {
          throw new Error(`${path} expose les documents de l'émetteur`);
        }
      }
    },
  },
  {
    name: 'stalwart: healthy, accepts a derived token signed with the dev key (D-61, D-69)',
    run: async () => {
      if (!(await fetch(`${STALWART_URL}/healthz/live`)).ok) throw new Error('healthz/live');
      const token = await signDerivedToken(
        'devstack-probe',
        'urn:ietf:params:oauth:scope:calendars',
      );
      const response = await fetch(`${STALWART_URL}/jmap/session`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const body = await response.text();
      if (response.status !== 200 || !body.includes('urn:ietf:params:jmap:calendars')) {
        throw new Error(`session JMAP : HTTP ${String(response.status)} ${body.slice(0, 200)}`);
      }
    },
  },
  {
    name: 'caddy: dav host routes only the DAV allow-list (D-63, T8)',
    run: async () => {
      const davBase = publicUrl('dav', '/').replace(/\/$/, '');
      const appBase = publicUrl('', '/').replace(/\/$/, '');
      const wrong: string[] = [];
      for (const probe of davProbes(davBase, appBase)) {
        const status = await rawStatus(probe.url);
        if (status !== probe.expect) {
          wrong.push(`${probe.url} → ${String(status)} (attendu ${String(probe.expect)})`);
        }
      }
      if (wrong.length > 0) throw new Error(wrong.join(' ; '));
    },
  },
  {
    name: 'caddy: content host serves only messages and attachments (D-77)',
    run: async () => {
      for (const path of ['/', '/api/v1/me', '/health/ready', '/m', '/m/%2e%2e/api/v1/me']) {
        const status = await rawStatus(publicUrl('content', path));
        if (status !== 404) throw new Error(`${path} → ${String(status)} (attendu 404)`);
      }
      // core lancé → 404 (ticket inconnu) ; arrêté → 502.
      const status = await rawStatus(publicUrl('content', '/m/inconnu'));
      if (![404, 502].includes(status)) throw new Error(`/m/inconnu → ${String(status)}`);
    },
  },
  {
    name: 'caddy: autoconfig host serves only the mail client configuration (D-74)',
    run: async () => {
      const base = publicUrl('autoconfig', '/').replace(/\/$/, '');
      const wrong: string[] = [];
      for (const probe of autoconfigProbes(base)) {
        const status = await rawStatus(probe.url);
        if (status !== probe.expect) {
          wrong.push(`${probe.url} → ${String(status)} (attendu ${String(probe.expect)})`);
        }
      }
      const xml = await getText(
        `${base}/mail/config-v1.1.xml?emailaddress=alice@newgate.localhost`,
      );
      const ports = [...xml.matchAll(/<port>(\d+)<\/port>\s*<socketType>SSL</g)].map((m) => m[1]);
      if (ports.join() !== '993,465' || !xml.includes('<username>%EMAILADDRESS%</username>')) {
        wrong.push(`configuration inattendue (ports ${ports.join(', ')})`);
      }
      if (wrong.length > 0) throw new Error(wrong.join(' ; '));
    },
  },
  {
    name: 'stalwart: IMAP and submission on the announced ports, with a certificate of the dev CA',
    run: async () => {
      const imap = await tlsBanner(DEV_STALWART.technicalDomain, 993);
      if (!imap.startsWith('* OK')) throw new Error(`IMAP : ${imap}`);
      const smtp = await tlsBanner(DEV_STALWART.technicalDomain, 465);
      if (!smtp.startsWith('220 ')) throw new Error(`SMTP : ${smtp}`);
    },
  },
  {
    name: 'mailpit: /api/v1/info',
    run: async () => {
      const info = JSON.parse(await getText(publicUrl('mail', '/api/v1/info'))) as {
        Version?: unknown;
      };
      if (typeof info.Version !== 'string') throw new Error('réponse sans Version');
    },
  },
  {
    name: 's3: create bucket, put, get, delete',
    run: async () => {
      const s3 = new S3Client({
        endpoint: publicUrl('s3', ''),
        region: 'us-east-1',
        forcePathStyle: true,
        credentials: { accessKeyId: dev.s3.accessKey, secretAccessKey: dev.s3.secretKey },
        requestHandler: {
          httpsAgent: new HttpsAgent({ ca: caddyRootCa(), lookup: localhostLookup }),
        },
      });
      const Bucket = `smoke-${String(Date.now())}`;
      const Key = 'hello.txt';
      try {
        await s3.send(new CreateBucketCommand({ Bucket }));
        await s3.send(new PutObjectCommand({ Bucket, Key, Body: 'bonjour' }));
        const got = await s3.send(new GetObjectCommand({ Bucket, Key }));
        const body = await got.Body?.transformToString();
        if (body !== 'bonjour') throw new Error(`contenu inattendu : ${String(body)}`);
        await s3.send(new DeleteObjectCommand({ Bucket, Key }));
        await s3.send(new DeleteBucketCommand({ Bucket }));
      } finally {
        s3.destroy();
      }
    },
  },
  {
    name: 'keycloak: OIDC discovery',
    run: async () => {
      const discovery = JSON.parse(
        await getText(`${REALM_ISSUER}/.well-known/openid-configuration`),
      ) as { issuer?: unknown };
      if (discovery.issuer !== REALM_ISSUER) {
        throw new Error(`issuer ${String(discovery.issuer)} ≠ ${REALM_ISSUER}`);
      }
    },
  },
  userTokenCheck('alice@acme.test', 'dev-alice-password', 'acme', 'globex'),
  userTokenCheck('bob@globex.test', 'dev-bob-password', 'globex', 'acme'),
  {
    name: 'keycloak: alice can use her account console',
    run: async () => {
      const { status, body } = await passwordGrant(DEVTOOLS, {
        username: 'alice@acme.test',
        password: 'dev-alice-password',
      });
      if (status !== 200) throw new Error(`HTTP ${String(status)} ${JSON.stringify(body)}`);
      const response = await fetch(`${REALM_ISSUER}/account/`, {
        headers: {
          authorization: `Bearer ${String(body.access_token)}`,
          accept: 'application/json',
        },
        dispatcher: httpsAgent(),
      });
      await response.body?.cancel();
      if (response.status !== 200) {
        throw new Error(
          `API du compte → HTTP ${String(response.status)} (rôles par défaut manquants ?)`,
        );
      }
    },
  },
  {
    name: 'keycloak: newgate-web refuses password grant',
    run: async () => {
      const { status, body } = await passwordGrant(
        { id: 'newgate-web' },
        { username: 'alice@acme.test', password: 'dev-alice-password' },
      );
      if (!['unauthorized_client', 'invalid_client'].includes(String(body.error))) {
        throw new Error(`HTTP ${String(status)} ${JSON.stringify(body)}`);
      }
    },
  },
  {
    name: 'keycloak: tokens carry tenant_id and audience newgate-api',
    run: async () => {
      for (const user of [ALICE, BOB]) {
        const aud = decodeClaims(await accessToken(user)).aud;
        const audiences = Array.isArray(aud) ? aud.map(String) : [String(aud)];
        if (!audiences.includes('newgate-api')) {
          throw new Error(`${user.username} : aud ${JSON.stringify(aud)} sans newgate-api`);
        }
      }
      if ((await tenantOf(ALICE)) === (await tenantOf(BOB))) {
        throw new Error('alice et bob ont le même tenant_id');
      }
    },
  },
  {
    name: 'keycloak: alice cannot change her tenant',
    run: async () => {
      const before = await tenantOf(ALICE);
      const bobs = await tenantOf(BOB);
      const headers = {
        authorization: `Bearer ${await accessToken(ALICE)}`,
        accept: 'application/json',
        'content-type': 'application/json',
      };
      const account = await fetch(`${REALM_ISSUER}/account/`, {
        headers,
        dispatcher: httpsAgent(),
      });
      const rep = (await account.json()) as { attributes?: Record<string, unknown> };
      const attempt = await fetch(`${REALM_ISSUER}/account/`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...rep,
          attributes: { ...rep.attributes, newgate_tenant_id: [bobs] },
        }),
        dispatcher: httpsAgent(),
      });
      await attempt.body?.cancel();
      // Quelle que soit la réponse de Keycloak, le tenant du jeton ne doit pas changer.
      const after = await tenantOf(ALICE);
      if (after !== before) throw new Error(`tenant_id modifié par alice : ${before} → ${after}`);
    },
  },
  {
    name: 'core: GET /api/v1/me end to end',
    run: async () => {
      const config = loadCoreConfig({
        ...devAppEnv(),
        NEWGATE_HTTP_PORT: '0',
        NEWGATE_LOG_LEVEL: 'silent',
      });
      const core = await startCore(config, { fetch: devFetch });
      try {
        const me = async (user: { username: string; password: string } | null) => {
          const response = await globalThis.fetch(`${core.url}/api/v1/me`, {
            headers: user === null ? {} : { authorization: `Bearer ${await accessToken(user)}` },
          });
          return {
            status: response.status,
            type: response.headers.get('content-type') ?? '',
            body: (await response.json()) as {
              user?: { email?: string };
              tenant?: { id?: string; name?: string };
            },
          };
        };
        const alice = await me(ALICE);
        if (alice.status !== 200 || alice.body.tenant?.name !== 'Acme') {
          throw new Error(`alice → HTTP ${String(alice.status)} ${JSON.stringify(alice.body)}`);
        }
        if (alice.body.user?.email !== ALICE.username) throw new Error('e-mail d’alice inattendu');
        if (alice.body.tenant.id !== (await tenantOf(ALICE))) throw new Error('tenant ≠ jeton');
        const bob = await me(BOB);
        if (bob.status !== 200 || bob.body.tenant?.name !== 'Globex') {
          throw new Error(`bob → HTTP ${String(bob.status)} ${JSON.stringify(bob.body)}`);
        }
        const anonymous = await me(null);
        if (anonymous.status !== 401 || !anonymous.type.startsWith('application/problem+json')) {
          throw new Error(`sans jeton → HTTP ${String(anonymous.status)} ${anonymous.type}`);
        }
      } finally {
        await core.close();
      }
    },
  },
  {
    name: 'core: drive upload and download',
    run: async () => {
      const config = loadCoreConfig({
        ...devAppEnv(),
        NEWGATE_HTTP_PORT: '0',
        NEWGATE_LOG_LEVEL: 'silent',
      });
      const core = await startCore(config, { fetch: devFetch });
      try {
        const bearer = { authorization: `Bearer ${await accessToken(ALICE)}` };
        const api = async (method: string, path: string, body?: unknown) => {
          const response = await globalThis.fetch(`${core.url}/api/v1${path}`, {
            method,
            headers: {
              ...bearer,
              ...(body === undefined ? {} : { 'content-type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          const text = await response.text();
          if (!response.ok)
            throw new Error(`${method} ${path} → HTTP ${String(response.status)} ${text}`);
          return (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>;
        };
        const root = String((await api('GET', '/drive/root')).nodeId);
        const bytes = randomBytes(64 * 1024);
        const { uploadId } = await api('POST', '/drive/uploads', {
          parentId: root,
          name: `smoke-${String(Date.now())}.bin`,
          sizeBytes: bytes.length,
        });
        const put = await globalThis.fetch(
          `${core.url}/api/v1/drive/uploads/${String(uploadId)}/content`,
          {
            method: 'PUT',
            headers: { ...bearer, 'content-type': 'application/octet-stream' },
            body: bytes,
          },
        );
        const file = (await put.json()) as { nodeId?: string };
        if (put.status !== 201 || file.nodeId === undefined) {
          throw new Error(`PUT content → HTTP ${String(put.status)}`);
        }
        const { url } = await api('POST', `/drive/nodes/${file.nodeId}/download`);
        // Sans jeton : le ticket fait office de droit (D-46).
        const got = await globalThis.fetch(`${core.url}${String(url)}`);
        const back = Buffer.from(await got.arrayBuffer());
        if (got.status !== 200 || !back.equals(bytes)) {
          throw new Error(
            `téléchargement → HTTP ${String(got.status)}, ${String(back.length)} octets`,
          );
        }
        await api('DELETE', `/drive/nodes/${file.nodeId}`);
        await api('DELETE', '/drive/trash');
      } finally {
        await core.close();
      }
    },
  },
  {
    name: 'worker: drains module outboxes',
    run: async () => {
      const sources = CORE_MODULES.map(({ module }) => ({
        module,
        relay: createOutboxRelay({
          module,
          connectionString: postgresUrl(`ngr_${module}`, modulePasswords(module).relayPassword),
        }),
      }));
      const worker = createWorker({
        sources,
        handlers: HANDLERS,
        logger: createLogger({ name: 'smoke-worker', level: 'silent' }),
      });
      try {
        for (let round = 0; round < 100; round++) {
          const { delivered, failed } = await worker.runOnce();
          if (failed > 0) throw new Error(`${String(failed)} événement(s) en échec`);
          if (delivered === 0) return;
        }
        throw new Error('outbox jamais vidée en 100 passages');
      } finally {
        await Promise.all(sources.map((s) => s.relay.close()));
      }
    },
  },
];

/** Éditeur Office (D-84, D-85), facultatif : contrôlé si `pnpm dev:office` l'a démarré. */
const officeChecks: Check[] = [
  {
    name: 'collabora: discovery announces the editor and its proof key',
    run: async () => {
      await officeVersion();
    },
  },
  {
    name: 'caddy: office host serves only the editor (D-85)',
    run: async () => {
      const wrong: string[] = [];
      for (const probe of officeProbes(publicUrl('office', ''), await officeVersion())) {
        const status = await rawStatus(probe.url);
        if (status !== probe.expect) {
          wrong.push(`${probe.url} → ${String(status)} (attendu ${String(probe.expect)})`);
        }
      }
      if (wrong.length > 0) throw new Error(wrong.join(' ; '));
    },
  },
  {
    name: 'caddy: the document WebSocket reaches the editor',
    run: async () => {
      const src = encodeURIComponent(`${DEV_OFFICE.site.wopiUrl}/wopi/files/inconnu`);
      const status = await websocketStatus('office.newgate.localhost', `/cool/ws?WOPISrc=${src}`);
      if (status !== 101) throw new Error(`HTTP ${String(status)} (attendu 101)`);
    },
  },
  {
    name: 'caddy: only the app may frame the editor, which reaches no other site',
    run: async () => {
      const url = publicUrl('office', `/browser/${await officeVersion()}/cool.html`);
      const response = await fetch(url, { dispatcher: httpsAgent() });
      await response.body?.cancel();
      const csp = response.headers.get('content-security-policy') ?? '';
      const ancestors = /frame-ancestors +([^;]*)/.exec(csp)?.[1]?.trim();
      if (ancestors !== DEV_OFFICE.site.appOrigin) {
        throw new Error(`frame-ancestors ${ancestors ?? 'absent'}`);
      }
      const hosts = [...csp.matchAll(/[a-z0-9-]+(?:\.[a-z0-9-]+)+/g)].map(([host]) => host);
      const foreign = hosts.filter((host) => !host.endsWith('newgate.localhost'));
      if (foreign.length > 0) throw new Error(`sites extérieurs admis : ${foreign.join(', ')}`);
    },
  },
];

const withOffice = officeStarted();
if (withOffice) checks.push(...officeChecks);
const results = await runChecks(checks);
for (const r of results) {
  console.log(r.ok ? `✓ ${r.name}` : `✗ ${r.name} — ${r.error ?? ''}`);
}
if (!withOffice) console.log('- éditeur Office non démarré, non contrôlé (pnpm dev:office)');
await closeDevAgent();
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
