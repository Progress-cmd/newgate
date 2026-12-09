import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import pg from 'pg';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { startPostgres, type TestPostgres } from './postgres.ts';
import type { TestIssuer } from './stalwart-issuer.ts';
import { renderStalwartPlan } from './stalwart-plan.ts';

/**
 * Image publiée par le workflow stalwart.yml depuis main (D-59), épinglée par empreinte. À mettre à
 * jour, avec infra/compose/dev.yml, après chaque publication d'une nouvelle version.
 */
export const PUBLISHED_STALWART_IMAGE =
  'ghcr.io/progress-cmd/newgate-stalwart:sha-b165084c10b5c2b51da67dbad7f2ac963afe93c1@sha256:430019950098e454d0b56f0336ae5016df26456e54ef9185c249599d2df76686';

/**
 * Image des tests : la publiée, ou celle de NEWGATE_STALWART_IMAGE (`newgate-stalwart:local`,
 * construite par `pnpm images:build stalwart`, pour éprouver une nouvelle version).
 */
export const STALWART_IMAGE = process.env.NEWGATE_STALWART_IMAGE ?? PUBLISHED_STALWART_IMAGE;

/** Domaine technique des comptes de test (arbitrage E6). */
export const STALWART_TEST_DOMAIN = 'dav.newgate.test';

export interface StalwartTestServer {
  /** `http://127.0.0.1:<port>` : l'unique écoute HTTP de Stalwart. */
  baseUrl: string;
  jmapUrl: string;
  davUrl: string;
  technicalDomain: string;
  /** Conteneur en cours, pour les mesures (`docker stats`) et les journaux. */
  containerId: string;
  /** Redémarre Stalwart (mêmes base et configuration) et attend qu'il réponde. */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

const DB_PASSWORD = 'dev-stalwart-test-db';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('no port'));
      });
    });
  });
}

async function createStalwartDatabase(postgres: TestPostgres): Promise<void> {
  const client = new pg.Client({ connectionString: postgres.adminUrl });
  await client.connect();
  try {
    await client.query(`CREATE ROLE stalwart LOGIN PASSWORD '${DB_PASSWORD}'`);
    await client.query('CREATE DATABASE stalwart OWNER stalwart');
  } finally {
    await client.end();
  }
}

/** Dernières lignes du journal (le flux de testcontainers suit le conteneur et ne finit pas). */
function containerLogs(container: StartedTestContainer): string {
  const result = spawnSync('docker', ['logs', '--tail', '80', container.getId()], {
    encoding: 'utf8',
  });
  return `${result.stdout}${result.stderr}`;
}

async function waitForHealth(baseUrl: string, container: StartedTestContainer): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/healthz/live`);
      if (response.ok) return;
    } catch {
      // pas encore à l'écoute
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Stalwart is not healthy after 60 s:\n${containerLogs(container)}`);
}

/**
 * Démarre un vrai Stalwart configuré comme en production (D-66) : base `stalwart` sur Postgres,
 * plan NDJSON appliqué par `stalwart-cli apply` en mode récupération, puis démarrage normal.
 * Les conteneurs partagent le réseau de l'hôte pour joindre l'émetteur de test sur 127.0.0.1
 * (Linux seulement, comme la CI).
 */
export async function startStalwartTestServer(opts: {
  /** Seule l'URL compte : l'émetteur peut ne pas encore écouter (fait 10). */
  issuer: Pick<TestIssuer, 'url'>;
  image?: string;
}): Promise<StalwartTestServer> {
  // En réseau hôte, un port libre peut être pris par un autre conteneur avant le nôtre (tests en
  // parallèle) : stalwart-cli joint alors l'autre serveur et échoue. Nouvel essai, nouveaux ports.
  for (let attempt = 1; ; attempt++) {
    try {
      return await startOnce(opts);
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

async function startOnce(opts: {
  issuer: Pick<TestIssuer, 'url'>;
  image?: string;
}): Promise<StalwartTestServer> {
  const image = opts.image ?? STALWART_IMAGE;
  const postgres = await startPostgres();
  const started: StartedTestContainer[] = [];
  const stop = async () => {
    for (const container of started.reverse()) await container.stop();
    await postgres.stop();
  };
  try {
    await createStalwartDatabase(postgres);
    const pgUrl = new URL(postgres.adminUrl);
    const config = JSON.stringify({
      '@type': 'PostgreSql',
      host: pgUrl.hostname,
      port: Number(pgUrl.port),
      database: 'stalwart',
      authUsername: 'stalwart',
      authSecret: { '@type': 'Value', secret: DB_PASSWORD },
    });
    const [httpPort, recoveryPort] = [await freePort(), await freePort()];
    const plan = renderStalwartPlan({
      issuerUrl: opts.issuer.url,
      technicalDomain: STALWART_TEST_DOMAIN,
      httpBind: `127.0.0.1:${String(httpPort)}`,
    });
    const files = [
      { content: config, target: '/etc/stalwart/config.json' },
      { content: plan, target: '/tmp/plan.ndjson' },
    ];

    // 1. Mode récupération : seule l'API d'administration tourne ; on applique le plan.
    const adminPassword = randomBytes(18).toString('base64url');
    const recovery = await new GenericContainer(image)
      .withNetworkMode('host')
      .withEnvironment({
        STALWART_RECOVERY_MODE: '1',
        STALWART_RECOVERY_MODE_BIND: '127.0.0.1',
        STALWART_RECOVERY_MODE_PORT: String(recoveryPort),
        STALWART_RECOVERY_ADMIN: `admin:${adminPassword}`,
      })
      .withCopyContentToContainer(files)
      .withWaitStrategy(Wait.forLogMessage(/open for troubleshooting and recovery/))
      .start();
    started.push(recovery);
    // Le message précède l'ouverture de l'écoute : on attend qu'elle réponde.
    await waitForHealth(`http://127.0.0.1:${String(recoveryPort)}`, recovery);
    const applied = await recovery.exec([
      'stalwart-cli',
      '--url',
      `http://127.0.0.1:${String(recoveryPort)}`,
      '--user',
      'admin',
      '--password',
      adminPassword,
      'apply',
      '--file',
      '/tmp/plan.ndjson',
    ]);
    if (applied.exitCode !== 0) {
      const logs = containerLogs(recovery);
      throw new Error(`stalwart-cli apply failed:\n${applied.output}\nserver:\n${logs}`);
    }
    await recovery.stop();
    started.pop();

    // 2. Démarrage normal, sans administrateur de récupération.
    const server = await new GenericContainer(image)
      .withNetworkMode('host')
      .withCopyContentToContainer(files.slice(0, 1))
      // La sonde de l'image vise le port 8080 ; ici l'écoute est sur un port libre.
      .withWaitStrategy(Wait.forLogMessage(/Network listener started|listen-start/))
      .withStartupTimeout(60_000)
      .start();
    started.push(server);
    const baseUrl = `http://127.0.0.1:${String(httpPort)}`;
    await waitForHealth(baseUrl, server);
    return {
      baseUrl,
      jmapUrl: `${baseUrl}/jmap/`,
      davUrl: `${baseUrl}/dav/`,
      technicalDomain: STALWART_TEST_DOMAIN,
      containerId: server.getId(),
      restart: async () => {
        await server.restart();
        await waitForHealth(baseUrl, server);
      },
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
