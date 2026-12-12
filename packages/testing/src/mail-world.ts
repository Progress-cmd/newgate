import { spawnSync } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
  Wait,
} from 'testcontainers';
import {
  type ContainerFile,
  freePort,
  MAIL_TEST_ISSUER_URL,
  startStalwartTestServer,
  type StalwartMailPorts,
  type StalwartTestServer,
  STALWART_TEST_DOMAIN,
} from './stalwart.ts';
import { createTestIssuer, type TestIssuer } from './stalwart-issuer.ts';
import {
  COREDNS_IMAGE,
  MAILPIT_IMAGE,
  type MailAccount,
  openMailAccount,
} from './stalwart-mail.ts';
import { CONTAINER_QUOTA } from './quota.ts';

/*
 * Monde mail de test (plan 2.2, tâche 4). Sur un réseau Docker dédié :
 * - le Stalwart de NewGate (`mx.newgate.internal`, domaine technique `dav.newgate.test`) ;
 * - un Stalwart « externe » (`mx.externe.internal`, comptes `<local>@externe.test`) ;
 * - CoreDNS, résolveur des deux Stalwart : zones de test modifiables (`dns.set`), le reste
 *   (noms des conteneurs) renvoyé au DNS de Docker ;
 * - Mailpit, puits SMTP (`mailpit.internal`) pour les domaines dont le MX pointe vers lui.
 * Les deux Stalwart reconnaissent une AC de test et présentent un certificat qu'elle a signé
 * pour leur nom de MX : la livraison de l'un à l'autre passe en TLS vérifié, comme entre deux
 * vrais serveurs (en TLS facultatif, un certificat refusé est un échec temporaire, fait 22).
 */

export interface MailWorldServer<Domain extends string> {
  /** Domaine des comptes de ce serveur. */
  domain: Domain;
  /** Nom du MX dans le réseau du monde. */
  smtpHost: string;
  /** Compte de `userId` (créé et doté d'un mot de passe d'application au premier appel). */
  account(userId: string): Promise<MailAccount>;
}

export interface MailWorld {
  network: StartedNetwork;
  issuer: TestIssuer;
  newgate: StalwartTestServer & StalwartMailPorts & MailWorldServer<typeof STALWART_TEST_DOMAIN>;
  external: StalwartTestServer &
    StalwartMailPorts &
    MailWorldServer<'externe.test'> & {
      /** Messages bruts du compte `<local>@externe.test`. */
      mailbox(local: string): Promise<string[]>;
    };
  dns: {
    /** Adresse de CoreDNS dans le réseau du monde. */
    address: string;
    /** Port de l'hôte (UDP et TCP) publié pour CoreDNS. */
    port: number;
    /**
     * Remplace la zone `zone` par ces enregistrements (format de fichier de zone, noms relatifs
     * à la zone) et attend que CoreDNS la serve.
     */
    set(zone: string, records: string): Promise<void>;
    /** Gèle CoreDNS : les questions restent sans réponse (résolveur muet). */
    pause(): Promise<void>;
    resume(): Promise<void>;
  };
  mailpit: {
    url: string;
    smtpHost: string;
    /** Messages bruts reçus par le puits. */
    messages(): Promise<string[]>;
  };
  /** AC de test (PEM) : les deux serveurs présentent un certificat à leur nom (`smtpHost`). */
  ca: string;
  /** Conteneurs rattachés au réseau du monde. */
  containerIds(): string[];
  /** Arrête tout, réseau compris. Idempotent. */
  close(): Promise<void>;
}

export interface MailWorldOptions {
  /** Plan NDJSON appliqué en plus au Stalwart de NewGate (après le rôle mail du monde). */
  newgatePlan?: string;
  /** Fichiers copiés dans le conteneur du Stalwart de NewGate. */
  newgateFiles?: ContainerFile[];
  image?: string;
}

const EXTERNAL_DOMAIN = 'externe.test';
const NEWGATE_MX = 'mx.newgate.internal';
const EXTERNAL_MX = 'mx.externe.internal';
const MAILPIT_HOST = 'mailpit.internal';
const TLS_DIR = '/etc/newgate-test';

const COREFILE = [
  '. {',
  '  auto {',
  String.raw`    directory /zones db\.(.*) {1}`,
  '    reload 1s',
  '  }',
  '  forward . 127.0.0.11',
  '  errors',
  '}',
  '',
].join('\n');

/** Fichier de zone : SOA (numéro de série donné, cache négatif court) et NS, puis `records`. */
function zoneFile(zone: string, serial: number, records: string): string {
  return [
    `$ORIGIN ${zone}.`,
    `@ 5 IN SOA ns.internal. admin.${zone}. ${String(serial)} 7200 3600 1209600 5`,
    '@ 5 IN NS ns.internal.',
    records.trim(),
    '',
  ].join('\n');
}

function openssl(args: string[], cwd: string): void {
  const result = spawnSync('openssl', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`openssl ${args[0] ?? ''}: ${result.stderr}`);
}

function docker(command: 'pause' | 'unpause', id: string): Promise<void> {
  const result = spawnSync('docker', [command, id], { encoding: 'utf8' });
  if (result.status !== 0) return Promise.reject(new Error(`docker ${command}: ${result.stderr}`));
  return Promise.resolve();
}

/** AC de test et un certificat serveur par nom (EC P-256, deux jours). */
export function testCertificates(hosts: string[]): {
  ca: string;
  servers: Map<string, { cert: string; key: string }>;
} {
  const dir = mkdtempSync(join(tmpdir(), 'newgate-mail-ca-'));
  try {
    const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
    openssl(
      [
        'req',
        '-x509',
        ...ec,
        '-keyout',
        'ca.key',
        '-out',
        'ca.pem',
        '-days',
        '2',
        '-subj',
        '/CN=NewGate mail world test CA',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign,cRLSign',
      ],
      dir,
    );
    const servers = new Map<string, { cert: string; key: string }>();
    for (const host of hosts) {
      writeFileSync(
        join(dir, `${host}.ext`),
        [
          'basicConstraints=critical,CA:FALSE',
          'keyUsage=critical,digitalSignature',
          'extendedKeyUsage=serverAuth,clientAuth',
          `subjectAltName=DNS:${host}`,
          '',
        ].join('\n'),
      );
      openssl(
        [
          'req',
          '-new',
          ...ec,
          '-keyout',
          `${host}.key`,
          '-out',
          `${host}.csr`,
          '-subj',
          `/CN=${host}`,
        ],
        dir,
      );
      openssl(
        [
          'x509',
          '-req',
          '-in',
          `${host}.csr`,
          '-CA',
          'ca.pem',
          '-CAkey',
          'ca.key',
          '-CAcreateserial',
          '-days',
          '2',
          '-extfile',
          `${host}.ext`,
          '-out',
          `${host}.pem`,
        ],
        dir,
      );
      servers.set(host, {
        cert: readFileSync(join(dir, `${host}.pem`), 'utf8'),
        key: readFileSync(join(dir, `${host}.key`), 'utf8'),
      });
    }
    return { ca: readFileSync(join(dir, 'ca.pem'), 'utf8'), servers };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Fichiers et plan TLS d'un Stalwart du monde : AC reconnue, certificat de son MX. */
function tlsSetup(ca: string, server: { cert: string; key: string }) {
  const files: ContainerFile[] = [
    { content: ca, target: `${TLS_DIR}/ca.pem` },
    { content: server.cert, target: `${TLS_DIR}/server.pem` },
    { content: server.key, target: `${TLS_DIR}/server.key` },
  ];
  const plan = JSON.stringify({
    '@type': 'create',
    object: 'Certificate',
    value: {
      'cert-mx': {
        certificate: { '@type': 'File', filePath: `${TLS_DIR}/server.pem` },
        privateKey: { '@type': 'File', filePath: `${TLS_DIR}/server.key` },
      },
    },
  });
  // rustls-platform-verifier lit les AC du système, que SSL_CERT_FILE remplace.
  return { files, plan, env: { SSL_CERT_FILE: `${TLS_DIR}/ca.pem` } };
}

export async function startMailWorld(opts: MailWorldOptions = {}): Promise<MailWorld> {
  const cleanups: (() => Promise<unknown>)[] = [];
  const close = async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
  };

  try {
    const network = await new Network().start();
    cleanups.push(() => network.stop());
    const issuer = await createTestIssuer({ publicUrl: MAIL_TEST_ISSUER_URL });
    cleanups.push(() => issuer.stop());

    const serials = new Map<string, number>();
    const initialZone = (zone: string, records: string) => {
      serials.set(zone, 1);
      return { target: `/zones/db.${zone}`, content: zoneFile(zone, 1, records) };
    };
    const dnsPort = await freePort();
    const dnsContainer: StartedTestContainer = await new GenericContainer(COREDNS_IMAGE)
      .withResourcesQuota(CONTAINER_QUOTA)
      .withNetwork(network)
      .withNetworkAliases('ns.internal')
      .withCopyContentToContainer([
        { target: '/Corefile', content: COREFILE },
        initialZone(EXTERNAL_DOMAIN, `@ 5 IN MX 10 ${EXTERNAL_MX}.`),
        initialZone('newgate.test', `@ 5 IN MX 10 ${NEWGATE_MX}.`),
        initialZone(STALWART_TEST_DOMAIN, `@ 5 IN MX 10 ${NEWGATE_MX}.`),
      ])
      .withCommand(['-conf', '/Corefile'])
      // Même port en UDP et en TCP : une réponse longue (clé DKIM RSA) se redemande en TCP.
      .withExposedPorts(
        { container: 53, host: dnsPort, protocol: 'udp' },
        { container: 53, host: dnsPort, protocol: 'tcp' },
      )
      .withWaitStrategy(Wait.forLogMessage(/CoreDNS-/))
      .start();
    cleanups.push(() => dnsContainer.stop());
    const dnsAddress = dnsContainer.getIpAddress(network.getName());

    const mailpitContainer = await new GenericContainer(MAILPIT_IMAGE)
      .withResourcesQuota(CONTAINER_QUOTA)
      .withNetwork(network)
      .withNetworkAliases(MAILPIT_HOST)
      .withEnvironment({ MP_SMTP_BIND_ADDR: '0.0.0.0:25' })
      .withExposedPorts(8025)
      .withWaitStrategy(Wait.forLogMessage(/accessible via/))
      .start();
    cleanups.push(() => mailpitContainer.stop());
    const mailpitUrl = `http://127.0.0.1:${String(mailpitContainer.getMappedPort(8025))}`;

    const certificates = testCertificates([NEWGATE_MX, EXTERNAL_MX]);
    const tlsFor = (host: string) => {
      const server = certificates.servers.get(host);
      if (!server) throw new Error(`no certificate for ${host}`);
      return tlsSetup(certificates.ca, server);
    };
    const newgateTls = tlsFor(NEWGATE_MX);
    const externalTls = tlsFor(EXTERNAL_MX);

    const [newgateServer, externalServer] = await Promise.all([
      startStalwartTestServer({
        issuer,
        mail: true,
        network,
        alias: NEWGATE_MX,
        dnsServer: dnsAddress,
        env: newgateTls.env,
        files: [...newgateTls.files, ...(opts.newgateFiles ?? [])],
        extraPlan: [newgateTls.plan, opts.newgatePlan ?? '']
          .filter((line) => line.trim() !== '')
          .join('\n'),
        ...(opts.image ? { image: opts.image } : {}),
      }),
      startStalwartTestServer({
        issuer,
        mail: true,
        network,
        serveIssuer: false,
        alias: EXTERNAL_MX,
        dnsServer: dnsAddress,
        technicalDomain: EXTERNAL_DOMAIN,
        env: externalTls.env,
        files: externalTls.files,
        extraPlan: externalTls.plan,
        ...(opts.image ? { image: opts.image } : {}),
      }),
    ]);
    // Les serveurs s'arrêtent avant le réseau (les nettoyages vont du dernier au premier).
    cleanups.push(
      () => newgateServer.stop(),
      () => externalServer.stop(),
    );

    const accounts = (server: StalwartTestServer) => {
      const opened = new Map<string, Promise<MailAccount>>();
      return (userId: string) => {
        let account = opened.get(userId);
        if (!account) {
          account = openMailAccount(server, issuer, userId);
          opened.set(userId, account);
        }
        return account;
      };
    };
    const externalAccount = accounts(externalServer);

    const resolver = new Resolver();
    resolver.setServers([`127.0.0.1:${String(dnsPort)}`]);

    return {
      network,
      issuer,
      newgate: Object.assign(newgateServer, {
        domain: STALWART_TEST_DOMAIN,
        smtpHost: NEWGATE_MX,
        account: accounts(newgateServer),
      } as const),
      external: Object.assign(externalServer, {
        domain: EXTERNAL_DOMAIN,
        smtpHost: EXTERNAL_MX,
        account: externalAccount,
        mailbox: async (local: string) => (await externalAccount(local)).rawMessages(),
      } as const),
      dns: {
        address: dnsAddress,
        port: dnsPort,
        pause: () => docker('pause', dnsContainer.getId()),
        resume: () => docker('unpause', dnsContainer.getId()),
        set: async (zone, records) => {
          const serial = (serials.get(zone) ?? 0) + 1;
          serials.set(zone, serial);
          await dnsContainer.copyContentToContainer([
            { target: `/zones/db.${zone}`, content: zoneFile(zone, serial, records) },
          ]);
          const deadline = Date.now() + 15_000;
          for (;;) {
            const soa = await resolver.resolveSoa(zone).catch(() => null);
            if (soa?.serial === serial) return;
            if (Date.now() > deadline)
              throw new Error(`zone ${zone} not served at ${String(serial)}`);
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        },
      },
      mailpit: {
        url: mailpitUrl,
        smtpHost: MAILPIT_HOST,
        messages: async () => {
          const response = await fetch(`${mailpitUrl}/api/v1/messages`);
          const { messages } = (await response.json()) as { messages: { ID: string }[] };
          return Promise.all(
            messages.map(async ({ ID }) =>
              (await fetch(`${mailpitUrl}/api/v1/message/${ID}/raw`)).text(),
            ),
          );
        },
      },
      ca: certificates.ca,
      containerIds: () => {
        const result = spawnSync(
          'docker',
          ['network', 'inspect', network.getName(), '--format', '{{json .Containers}}'],
          { encoding: 'utf8' },
        );
        if (result.status !== 0) return [];
        return Object.keys(JSON.parse(result.stdout) as Record<string, unknown>);
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Unbound dans le réseau du monde, avec la configuration et l'image de la stack de production. Rend
 * son adresse dans ce réseau ; à arrêter avant le monde.
 */
export async function startUnbound(
  world: Pick<MailWorld, 'network'>,
  opts: { image: string; conf: string },
): Promise<{ address: string; stop(): Promise<void> }> {
  const container = await new GenericContainer(opts.image)
    .withResourcesQuota(CONTAINER_QUOTA)
    .withNetwork(world.network)
    .withUser('101:102')
    .withCopyContentToContainer([
      { target: '/etc/unbound/unbound.conf', content: opts.conf, mode: 0o644 },
    ])
    .withCommand(['-d', '-c', '/etc/unbound/unbound.conf'])
    .withWaitStrategy(Wait.forLogMessage(/start of service/))
    .start();
  return {
    address: container.getIpAddress(world.network.getName()),
    stop: async () => {
      await container.stop();
    },
  };
}
