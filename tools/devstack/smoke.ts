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
import { type Check, runChecks } from './checks.ts';
import { caddyRootCa, dev, localhostLookup, postgresUrl, publicUrl } from './dev-env.ts';

const REALM_ISSUER = publicUrl('auth', '/realms/newgate');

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
];

const results = await runChecks(checks);
for (const r of results) {
  console.log(r.ok ? `✓ ${r.name}` : `✗ ${r.name} — ${r.error ?? ''}`);
}
await agent?.close();
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
