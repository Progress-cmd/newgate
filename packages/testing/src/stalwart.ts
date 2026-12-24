import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import pg from 'pg';
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
  Wait,
} from 'testcontainers';
import { startPostgres, type TestPostgres } from './postgres.ts';
import type { TestIssuer } from './stalwart-issuer.ts';
import { recoveryAdminPassword, renderStalwartPlan } from './stalwart-plan.ts';
import { CONTAINER_QUOTA } from './quota.ts';

/**
 * Image publiée par le workflow stalwart.yml depuis main (D-59), épinglée par empreinte. À mettre à
 * jour, avec infra/compose/dev.yml, après chaque publication d'une nouvelle version.
 */
export const PUBLISHED_STALWART_IMAGE =
  'ghcr.io/progress-cmd/newgate-stalwart:sha-fd74aa3d81821cf8f478cfa67666eb678fc3159a@sha256:948e1d7feb23f01d66e32591b0a1852559694b7df7dfce975434e08009491798';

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
  /**
   * Applique un plan NDJSON comme en production : arrêt, mode récupération, `stalwart-cli apply`,
   * puis redémarrage normal (mêmes ports).
   */
  applyPlan(ndjson: string): Promise<void>;
  /**
   * Arrête Stalwart, le relance en mode récupération et donne la main à `work` avec
   * l'administrateur de récupération, puis redémarre en mode normal.
   */
  withRecovery<T>(work: (admin: RecoveryAdmin) => Promise<T>): Promise<T>;
  /** Journal complet du conteneur en cours (depuis son dernier démarrage). */
  logs(): string;
  stop(): Promise<void>;
}

/** Administrateur du mode récupération (D-66) : JMAP d'administration et `stalwart-cli apply`. */
export interface RecoveryAdmin {
  jmap(
    using: string[],
    methodCalls: unknown[],
  ): Promise<[string, Record<string, unknown>, string][]>;
  /** Compte de l'administrateur, pour les méthodes `x:*`. */
  accountId: string;
  apply(ndjson: string): Promise<void>;
}

/** Écoutes mail du serveur de test (`mail: true`), publiées sur 127.0.0.1. */
export interface StalwartMailPorts {
  /** SMTP d'entrée (le 25 de production), sans TLS implicite. */
  smtpPort: number;
  /** Soumission en TLS implicite (le 465), certificat auto-signé de Stalwart. */
  submissionPort: number;
  /** Soumission en STARTTLS (le 587). */
  submissionStartTlsPort: number;
  /** IMAP en TLS implicite (le 993), certificat auto-signé de Stalwart. */
  imapPort: number;
  /** Port de l'hôte publié pour un port du conteneur (`extraPorts`). */
  hostPort(containerPort: number): number;
  /** Réseau Docker du serveur, pour y ajouter des voisins (DNS, puits SMTP). */
  network: StartedNetwork;
}

export interface StalwartTestServerOptions {
  /**
   * Seule l'URL compte : l'émetteur peut ne pas encore écouter (fait 10). En mode `mail`, ses
   * documents sont servis dans le réseau Docker des tests à l'hôte de son URL (port 80).
   */
  issuer: Pick<TestIssuer, 'url'> & Partial<Pick<TestIssuer, 'documents'>>;
  image?: string;
  /**
   * Ouvre en plus les écoutes SMTP (25), soumission (465) et IMAP (993). Stalwart tourne alors
   * sur le réseau bridge de Docker, avec ses vrais ports (ses réglages par défaut testent
   * `local_port == 25`), publiés sur des ports libres de l'hôte. Postgres et l'émetteur sont
   * dans le même réseau Docker : `createTestIssuer({ publicUrl: MAIL_TEST_ISSUER_URL })`.
   */
  mail?: boolean;
  /** Lignes NDJSON ajoutées au plan rendu, pour les faits qui éprouvent un réglage. */
  extraPlan?: string;
  /** Mode `mail` : ports du conteneur publiés en plus (écoutes ajoutées par `extraPlan`). */
  extraPorts?: number[];
  /**
   * Mode `mail` : réseau Docker existant à rejoindre (monde mail à plusieurs serveurs) ; il n'est
   * pas arrêté avec le serveur. Sans lui, le serveur crée et arrête son propre réseau.
   */
  network?: StartedNetwork;
  /** Mode `mail` : sert les documents de l'émetteur dans le réseau (défaut : oui). */
  serveIssuer?: boolean;
  /** Mode `mail` : nom du conteneur Stalwart dans le réseau (`mx.externe.internal`, par exemple). */
  alias?: string;
  /** Mode `mail` : adresse IP d'un serveur DNS du réseau, résolveur de Stalwart (UDP). */
  dnsServer?: string;
  /** Mode `mail` : variables d'environnement du conteneur (`SSL_CERT_FILE` d'une AC de test). */
  env?: Record<string, string>;
  /** Mode `mail` : domaines des adresses lisibles (DKIM automatique), comme `mail.domains`. */
  mailDomains?: string[];
  /** Domaine technique des comptes (`dav.newgate.test` par défaut). */
  technicalDomain?: string;
  /** Fichiers copiés dans chaque conteneur Stalwart (règles antispam locales, par exemple). */
  files?: ContainerFile[];
}

const DB_PASSWORD = 'dev-stalwart-test-db';

export async function freePort(): Promise<number> {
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
function containerLogs(container: StartedTestContainer, tail = '80'): string {
  const result = spawnSync('docker', ['logs', '--tail', tail, container.getId()], {
    // Synchrone : sans délai, un démon Docker muet bloquerait le processus, délais de vitest compris.
    timeout: 30_000,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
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

/** Ports de Stalwart dans son conteneur, en mode `mail` (réseau bridge). */
const CONTAINER_PORT = {
  http: 8080,
  recovery: 8081,
  smtp: 25,
  submission: 465,
  submissionStartTls: 587,
  imap: 993,
};

/** Écoutes mail du mode `mail` : les vrais ports, dans le conteneur (les règles testent `local_port`). */
const MAIL_BINDS = {
  smtp: `0.0.0.0:${String(CONTAINER_PORT.smtp)}`,
  submissions: `0.0.0.0:${String(CONTAINER_PORT.submission)}`,
  submission: `0.0.0.0:${String(CONTAINER_PORT.submissionStartTls)}`,
  imaps: `0.0.0.0:${String(CONTAINER_PORT.imap)}`,
};

/** Résolveur DNS de Stalwart : un serveur du réseau de test, en UDP. */
function dnsResolverPlan(address: string): string {
  return JSON.stringify({
    '@type': 'update',
    object: 'DnsResolver',
    value: { '@type': 'Custom', servers: { 0: { protocol: 'udp', address, port: 53 } } },
  });
}

/** URL de l'émetteur de test en mode `mail`, servie par un conteneur du réseau des tests. */
export const MAIL_TEST_ISSUER_URL = 'http://issuer.newgate.test';

/** Serveur de fichiers de l'émetteur (même image que la pile de dev). */
const CADDY_IMAGE = 'caddy:2.11.9-alpine';

/**
 * Réseau du serveur de test. Sans `mail` : réseau de l'hôte, ports libres (agenda et contacts).
 * Avec `mail` : réseau Docker dédié (le pare-feu de l'hôte peut refuser ce qui vient des
 * conteneurs), vrais ports dans le conteneur, publiés sur des ports libres de l'hôte.
 */
interface Placement {
  postgres: TestPostgres;
  httpBind: string;
  /** Postgres vu de Stalwart. */
  pgHost: string;
  pgPort: number;
  /** Port de récupération vu de l'hôte, et réglage du conteneur. */
  recoveryHostPort: number;
  recoveryBind: string;
  recoveryPort: number;
  /** Réseau et ports publiés d'un conteneur Stalwart. */
  network(container: GenericContainer): GenericContainer;
  httpHostPort: number;
  mail?: StalwartMailPorts;
}

async function placement(
  opts: StalwartTestServerOptions,
  cleanups: (() => Promise<unknown>)[],
): Promise<Placement> {
  if (!opts.mail) {
    const postgres = await startPostgres();
    cleanups.push(() => postgres.stop());
    const pgUrl = new URL(postgres.adminUrl);
    const [httpPort, recoveryPort] = [await freePort(), await freePort()];
    return {
      postgres,
      httpBind: `127.0.0.1:${String(httpPort)}`,
      pgHost: pgUrl.hostname,
      pgPort: Number(pgUrl.port),
      recoveryHostPort: recoveryPort,
      recoveryBind: '127.0.0.1',
      recoveryPort,
      network: (container) => container.withNetworkMode('host'),
      httpHostPort: httpPort,
    };
  }

  const documents = opts.issuer.documents?.();
  const issuerUrl = new URL(opts.issuer.url);
  if (!documents || issuerUrl.port !== '') {
    throw new Error('mail mode needs an issuer with documents, on port 80 (MAIL_TEST_ISSUER_URL)');
  }
  let network = opts.network;
  if (!network) {
    const created = await new Network().start();
    cleanups.push(() => created.stop());
    network = created;
  }
  // Alias propre au serveur : plusieurs serveurs peuvent partager un réseau.
  const pgAlias = `postgres-${randomBytes(4).toString('hex')}`;
  const postgres = await startPostgres({ network, alias: pgAlias });
  cleanups.push(() => postgres.stop());
  if (opts.serveIssuer ?? true) {
    const issuer = await new GenericContainer(CADDY_IMAGE)
      .withResourcesQuota(CONTAINER_QUOTA)
      .withNetwork(network)
      .withNetworkAliases(issuerUrl.hostname)
      .withCopyContentToContainer(
        Object.entries(documents).map(([path, content]) => ({ content, target: `/srv${path}` })),
      )
      .withCommand(['caddy', 'file-server', '--root', '/srv', '--listen', ':80'])
      .withWaitStrategy(Wait.forLogMessage(/serving static files/))
      .start();
    cleanups.push(() => issuer.stop());
  }
  const joined = network;

  const host = {
    http: await freePort(),
    recovery: await freePort(),
    smtp: await freePort(),
    submission: await freePort(),
    submissionStartTls: await freePort(),
    imap: await freePort(),
  };
  const bind = (name: keyof typeof host) => ({ container: CONTAINER_PORT[name], host: host[name] });
  const extra = new Map<number, number>();
  for (const port of opts.extraPorts ?? []) extra.set(port, await freePort());
  const internal = postgres.internal ?? { host: pgAlias, port: 5432 };
  return {
    postgres,
    httpBind: `0.0.0.0:${String(CONTAINER_PORT.http)}`,
    pgHost: internal.host,
    pgPort: internal.port,
    recoveryHostPort: host.recovery,
    recoveryBind: '0.0.0.0',
    recoveryPort: CONTAINER_PORT.recovery,
    network: (container) =>
      (opts.alias ? container.withNetworkAliases(opts.alias) : container)
        .withEnvironment(opts.env ?? {})
        .withNetwork(joined)
        .withExposedPorts(
          bind('http'),
          bind('recovery'),
          bind('smtp'),
          bind('submission'),
          bind('submissionStartTls'),
          bind('imap'),
          ...[...extra].map(([containerPort, hostPort]) => ({
            container: containerPort,
            host: hostPort,
          })),
        ),
    httpHostPort: host.http,
    mail: {
      smtpPort: host.smtp,
      submissionPort: host.submission,
      submissionStartTlsPort: host.submissionStartTls,
      imapPort: host.imap,
      network: joined,
      hostPort: (containerPort) => {
        const port = extra.get(containerPort);
        if (port === undefined) throw new Error(`port ${String(containerPort)} is not published`);
        return port;
      },
    },
  };
}

/**
 * Démarre un vrai Stalwart configuré comme en production (D-66) : base `stalwart` sur Postgres,
 * plan NDJSON appliqué par `stalwart-cli apply` en mode récupération, puis démarrage normal.
 * Sans `mail`, les conteneurs partagent le réseau de l'hôte pour joindre l'émetteur de test sur
 * 127.0.0.1 (Linux seulement, comme la CI).
 */
export async function startStalwartTestServer(
  opts: StalwartTestServerOptions & { mail: true },
): Promise<StalwartTestServer & StalwartMailPorts>;
export async function startStalwartTestServer(
  opts: StalwartTestServerOptions,
): Promise<StalwartTestServer>;
export async function startStalwartTestServer(
  opts: StalwartTestServerOptions,
): Promise<StalwartTestServer> {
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

export interface ContainerFile {
  content: string;
  target: string;
  mode?: number;
}

/** Mode récupération : seule l'API d'administration tourne ; `work` s'y exécute, puis arrêt. */
async function inRecovery<T>(
  image: string,
  where: Placement,
  files: ContainerFile[],
  work: (admin: RecoveryAdmin) => Promise<T>,
): Promise<T> {
  const adminPassword = recoveryAdminPassword();
  const recovery = await where
    .network(new GenericContainer(image).withResourcesQuota(CONTAINER_QUOTA))
    .withEnvironment({
      STALWART_RECOVERY_MODE: '1',
      STALWART_RECOVERY_MODE_BIND: where.recoveryBind,
      STALWART_RECOVERY_MODE_PORT: String(where.recoveryPort),
      STALWART_RECOVERY_ADMIN: `admin:${adminPassword}`,
    })
    .withCopyContentToContainer(files)
    .withWaitStrategy(Wait.forLogMessage(/open for troubleshooting and recovery/))
    .start();
  try {
    const hostUrl = `http://127.0.0.1:${String(where.recoveryHostPort)}`;
    // Le message précède l'ouverture de l'écoute : on attend qu'elle réponde.
    await waitForHealth(hostUrl, recovery);
    const authorization = `Basic ${Buffer.from(`admin:${adminPassword}`).toString('base64')}`;
    const response = await fetch(`${hostUrl}/jmap/session`, { headers: { authorization } });
    if (!response.ok) {
      throw new Error(`recovery session ${String(response.status)}: ${await response.text()}`);
    }
    const session = (await response.json()) as { primaryAccounts: Record<string, string> };
    const admin: RecoveryAdmin = {
      accountId: session.primaryAccounts['urn:stalwart:jmap'] ?? '',
      jmap: async (using, methodCalls) => {
        const response = await fetch(`${hostUrl}/jmap/`, {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json' },
          body: JSON.stringify({ using, methodCalls }),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(`recovery JMAP ${String(response.status)}: ${text}`);
        return (
          JSON.parse(text) as { methodResponses: [string, Record<string, unknown>, string][] }
        ).methodResponses;
      },
      apply: async (ndjson) => {
        await recovery.copyContentToContainer([
          { content: `${ndjson.trim()}\n`, target: '/tmp/plan.ndjson' },
        ]);
        const applied = await recovery.exec([
          'stalwart-cli',
          '--url',
          `http://127.0.0.1:${String(where.recoveryPort)}`,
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
      },
    };
    return await work(admin);
  } finally {
    await recovery.stop();
  }
}

async function startNormal(
  image: string,
  where: Placement,
  files: ContainerFile[],
  baseUrl: string,
) {
  const server = await where
    .network(new GenericContainer(image).withResourcesQuota(CONTAINER_QUOTA))
    .withCopyContentToContainer(files)
    // La sonde de l'image vise le port 8080 ; en réseau hôte, l'écoute est sur un port libre.
    .withWaitStrategy(Wait.forLogMessage(/Network listener started|listen-start/))
    .withStartupTimeout(60_000)
    .start();
  try {
    await waitForHealth(baseUrl, server);
  } catch (error) {
    await server.stop();
    throw error;
  }
  return server;
}

/**
 * Étiquettes antispam remises à zéro dans les tests seulement : elles sanctionnent un domaine hors
 * de la liste publique des suffixes (`.test`) ou une adresse sans nom inverse, donc tout message du
 * réseau de test. Sans cela, un message ordinaire serait classé indésirable.
 */
const TEST_NETWORK_TAGS = ['FROM_INVALID', 'ENV_FROM_INVALID', 'HELO_NOT_FQDN', 'RDNS_NONE'];

function testNetworkTagsPlan(): string {
  return JSON.stringify({
    '@type': 'upsert',
    object: 'SpamTag',
    matchOn: ['tag'],
    value: Object.fromEntries(
      TEST_NETWORK_TAGS.map((tag) => [`test-${tag}`, { '@type': 'Score', tag, score: 0 }]),
    ),
  });
}

async function startOnce(opts: StalwartTestServerOptions): Promise<StalwartTestServer> {
  const image = opts.image ?? STALWART_IMAGE;
  const cleanups: (() => Promise<unknown>)[] = [];
  let server: StartedTestContainer | undefined;
  const stop = async () => {
    await server?.stop();
    server = undefined;
    for (const cleanup of cleanups.reverse()) await cleanup();
    cleanups.length = 0;
  };
  try {
    const where = await placement(opts, cleanups);
    const technicalDomain = opts.technicalDomain ?? STALWART_TEST_DOMAIN;
    await createStalwartDatabase(where.postgres);
    const config: ContainerFile = {
      target: '/etc/stalwart/config.json',
      content: JSON.stringify({
        '@type': 'PostgreSql',
        host: where.pgHost,
        port: where.pgPort,
        database: 'stalwart',
        authUsername: 'stalwart',
        authSecret: { '@type': 'Value', secret: DB_PASSWORD },
      }),
    };
    const plan = [
      renderStalwartPlan({
        issuerUrl: opts.issuer.url,
        technicalDomain,
        httpBind: where.httpBind,
        ...(where.mail ? { mail: { binds: MAIL_BINDS, domains: opts.mailDomains ?? [] } } : {}),
      }).trimEnd(),
      ...(where.mail ? [testNetworkTagsPlan()] : []),
      ...(opts.dnsServer ? [dnsResolverPlan(opts.dnsServer)] : []),
      ...(opts.extraPlan ? [opts.extraPlan.trim()] : []),
    ].join('\n');

    const files = [config, ...(opts.files ?? [])];
    await inRecovery(image, where, files, (admin) => admin.apply(plan));
    const baseUrl = `http://127.0.0.1:${String(where.httpHostPort)}`;
    server = await startNormal(image, where, files, baseUrl);
    const withRecovery = async <T>(work: (admin: RecoveryAdmin) => Promise<T>): Promise<T> => {
      await server?.stop();
      server = undefined;
      try {
        return await inRecovery(image, where, files, work);
      } finally {
        server = await startNormal(image, where, files, baseUrl);
      }
    };
    const handle: StalwartTestServer = {
      baseUrl,
      jmapUrl: `${baseUrl}/jmap/`,
      davUrl: `${baseUrl}/dav/`,
      technicalDomain,
      get containerId() {
        if (!server) throw new Error('Stalwart is stopped');
        return server.getId();
      },
      restart: async () => {
        if (!server) throw new Error('Stalwart is stopped');
        await server.restart();
        await waitForHealth(baseUrl, server);
      },
      applyPlan: (ndjson: string) => withRecovery((admin) => admin.apply(ndjson)),
      withRecovery,
      logs: () => (server ? containerLogs(server, 'all') : ''),
      stop,
    };
    return where.mail ? Object.assign(handle, where.mail) : handle;
  } catch (error) {
    await stop();
    throw error;
  }
}
