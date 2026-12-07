// Vérifie que chaque service de la pile de développement répond (pnpm dev:infra:check).
import { Agent as HttpsAgent } from 'node:https';
import { connect } from 'node:net';
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import pg from 'pg';
import { Agent, fetch } from 'undici';
import { databaseInvariantViolations } from '@newgate/platform';
import { type Check, runChecks } from './checks.ts';
import { CORE_MODULES } from './modules.ts';
import { caddyRootCa, dev, localhostLookup, postgresUrl, publicUrl } from './dev-env.ts';

const REALM_ISSUER = publicUrl('auth', '/realms/newgate');
/** Client réservé au realm de développement (password grant) : n'existe nulle part ailleurs. */
const DEVTOOLS = { id: 'newgate-devtools', secret: 'dev-devtools-secret' };

let agent: Agent | undefined;
function httpsAgent(): Agent {
  agent ??= new Agent({ connect: { ca: caddyRootCa(), lookup: localhostLookup } });
  return agent;
}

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

/** Organisations du claim `organization` (liste d'alias ou objet indexé par alias). Signature non vérifiée : check de dev. */
function tokenOrganizations(accessToken: unknown): string[] {
  if (typeof accessToken !== 'string') throw new Error('pas de access_token');
  const payload = accessToken.split('.')[1] ?? '';
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
    organization?: unknown;
  };
  const org = claims.organization;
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
];

const results = await runChecks(checks);
for (const r of results) {
  console.log(r.ok ? `✓ ${r.name}` : `✗ ${r.name} — ${r.error ?? ''}`);
}
await agent?.close();
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
