import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GenericContainer,
  getContainerRuntimeClient,
  getReaper,
  LABEL_TESTCONTAINERS_SESSION_ID,
  StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { eicar } from './eicar.ts';

/** Même image que la pile de dev (infra/compose/dev.yml), épinglée par l'empreinte de l'index OCI (D-88, tâche 2). */
export const CLAMAV_IMAGE =
  'clamav/clamav:1.4.7_base@sha256:6a9f4d117ac4a9714276effa0ef72e9569c70960c3c97a290d891832f02685c7';

/** Réglages de D-88 : la source de `infra/services/clamav/clamd.conf` (un test les compare). */
export const CLAMD_SETTINGS: Readonly<Record<string, string>> = {
  Foreground: 'yes',
  LogTime: 'yes',
  LogClean: 'no',
  LogVerbose: 'no',
  TCPSocket: '3310',
  TCPAddr: '0.0.0.0',
  DatabaseDirectory: '/var/lib/clamav',
  TemporaryDirectory: '/var/log/clamav',
  LeaveTemporaryFiles: 'no',
  ConcurrentDatabaseReload: 'no',
  SelfCheck: '3600',
  MaxThreads: '2',
  MaxConnectionQueueLength: '15',
  StreamMaxLength: '1024M',
  MaxFileSize: '1024M',
  MaxScanSize: '2048M',
  MaxRecursion: '16',
  MaxFiles: '10000',
  MaxScanTime: '300000',
  ReadTimeout: '120',
  CommandReadTimeout: '30',
  SendBufTimeout: '500',
  AlertEncryptedArchive: 'yes',
  AlertEncryptedDoc: 'no',
  AlertOLE2Macros: 'no',
  AlertExceedsMax: 'yes',
  AlertBrokenExecutables: 'no',
  DetectPUA: 'no',
  HeuristicAlerts: 'yes',
  HeuristicScanPrecedence: 'no',
  BytecodeSecurity: 'TrustSigned',
  BytecodeUnsigned: 'no',
  // ClamAV décode les images pour leur empreinte floue : un PNG géant de 49 Kio fait tuer clamd (1 536 Mio).
  ScanImageFuzzyHash: 'no',
};

/** Utilisateur et groupe `clamav` de l'image. */
export const CLAMD_USER = '100:101';

/** Dossier temporaire de `clamd` : un volume disque, pas un tmpfs (D-88). */
export const CLAMD_TEMP_DIR = '/var/log/clamav';

/** Point d'entrée de `clamd` (le `/init` de l'image demande root) : vide le dossier temporaire à chaque démarrage. */
export const CLAMD_ENTRYPOINT: readonly string[] = [
  'sh',
  '-c',
  `find ${CLAMD_TEMP_DIR} -mindepth 1 -delete; exec clamd --foreground --config-file=/etc/clamav/clamd.conf`,
];

/**
 * Sonde de santé dans le conteneur : analyse d'un EICAR assemblé à l'exécution, `FOUND` attendu. Jamais `PING` :
 * après un rechargement raté, `clamd` répond `PONG` sans moteur (tâche 2, F3).
 */
export const CLAMD_HEALTHCHECK = [
  "{ printf 'nINSTREAM\\n\\000\\000\\000D';",
  "printf '%s%s%s%s' 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' 'EICAR-STANDARD-' 'ANTIVIRUS-TEST-FILE' '!$H+H*';",
  "printf '\\000\\000\\000\\000'; }",
  '| nc -w 5 127.0.0.1 3310 | grep -q FOUND',
].join(' ');

/** Contenu de la signature `NewGate.Test.Marker` (`test-signatures/newgate-test.ndb`). */
export function MARKER_BYTES(): Buffer {
  return Buffer.from('NEWGATE-TEST-MARKER-0001');
}

const SERVICE_DIR = join(import.meta.dirname, '..', '..', '..', 'infra', 'services', 'clamav');
export const CLAMD_CONF_FILE = join(SERVICE_DIR, 'clamd.conf');
export const TEST_SIGNATURES_DIR = join(SERVICE_DIR, 'test-signatures');

/**
 * Écrit la base de signatures de test dans `dir` : la signature maison du dépôt et `NewGate.Test.EICAR`
 * (empreinte et taille d'EICAR, calculées ici). Les droits laissent l'utilisateur `clamav` lire.
 */
export function writeTestSignatures(dir: string): void {
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  const sample = eicar();
  const md5 = createHash('md5').update(sample).digest('hex');
  writeFileSync(
    join(dir, 'newgate-eicar.hdb'),
    `${md5}:${String(sample.length)}:NewGate.Test.EICAR\n`,
  );
  copyFileSync(join(TEST_SIGNATURES_DIR, 'newgate-test.ndb'), join(dir, 'newgate-test.ndb'));
  for (const name of ['newgate-eicar.hdb', 'newgate-test.ndb']) chmodSync(join(dir, name), 0o644);
}

/**
 * Passe `data` à `clamd` par `INSTREAM` et rend sa réponse (`stream: OK`, `stream: <nom> FOUND`, `… ERROR`).
 * Client de test seulement : le client du worker est écrit à part (tâche 7).
 */
export function scanBuffer(url: string, data: Uint8Array, timeoutMs = 60_000): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = connect({ host: hostname, port: Number(port) });
    let reply = '';
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('clamd: délai dépassé'));
    });
    socket.on('data', (chunk: Buffer) => {
      reply += chunk.toString('latin1');
    });
    socket.on('error', reject);
    socket.on('close', () => {
      resolve(reply.replaceAll('\0', '').trim());
    });
    socket.on('connect', () => {
      socket.write('nINSTREAM\n');
      for (let at = 0; at < data.length; at += 65_536) {
        const part = data.subarray(at, at + 65_536);
        const head = Buffer.alloc(4);
        head.writeUInt32BE(part.length);
        socket.write(head);
        socket.write(part);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

/** Vrai si `clamd` détecte EICAR, sous le nom de test ou celui des signatures officielles : la seule santé qui compte (jamais `PING`). */
export async function clamdIsHealthy(url: string): Promise<boolean> {
  try {
    return /^stream: \S+ FOUND$/.test(await scanBuffer(url, eicar(), 15_000));
  } catch {
    return false;
  }
}

export interface ClamdTestServer {
  /** `tcp://<ip>:3310` : l'adresse du conteneur sur son réseau interne (aucun port n'est publié). */
  url: string;
  container: StartedTestContainer;
  networkName: string;
  healthcheck: string;
  stop(): Promise<void>;
}

export interface ClamdTestOptions {
  /** `'test'` (défaut) : signatures de test du dépôt ; sinon un dossier de signatures officielles, monté en lecture seule. */
  signatures?: string;
  /** Limite de mémoire du conteneur, en Gio. Défaut : 0,5 avec les signatures de test, 1,5 sinon. */
  memoryGb?: number;
}

/** `GenericContainer` n'expose ni la racine en lecture seule ni la limite de swap. */
class HardenedContainer extends GenericContainer {
  /** Comme `memswap_limit` = `mem_limit` dans la stack : sans cela Docker accorde autant de swap que de mémoire. */
  noSwap(memoryGb: number): this {
    this.hostConfig.MemorySwap = memoryGb * 1024 ** 3;
    return this;
  }

  readOnlyRoot(): this {
    this.hostConfig.ReadonlyRootfs = true;
    return this;
  }
}

/**
 * `clamd` dans l'image de la stack, durci comme elle (non-root, racine en lecture seule, sans capacité) sur un
 * réseau interne sans sortie. Les signatures de test suffisent en CI : aucun `freshclam` (D-96).
 */
export async function startClamdTestServer(opts: ClamdTestOptions = {}): Promise<ClamdTestServer> {
  const cleanups: (() => unknown)[] = [];
  const close = async () => {
    for (const cleanup of cleanups.splice(0).reverse())
      await Promise.resolve(cleanup()).catch(() => undefined);
  };
  try {
    const signatures = opts.signatures ?? 'test';
    let signaturesDir: string;
    if (signatures === 'test') {
      signaturesDir = mkdtempSync(join(tmpdir(), 'newgate-clamd-'));
      const created = signaturesDir;
      cleanups.push(() => {
        rmSync(created, { recursive: true, force: true });
      });
      writeTestSignatures(created);
    } else {
      signaturesDir = signatures;
    }

    const client = await getContainerRuntimeClient();
    const reaper = await getReaper(client);
    const name = `newgate-scan-${String(process.pid)}-${String(Date.now())}`;
    const dockerNetwork = await client.network.create({
      Name: name,
      Driver: 'bridge',
      Internal: true,
      Labels: { [LABEL_TESTCONTAINERS_SESSION_ID]: reaper.sessionId },
    });
    const network = new StartedNetwork(client, name, dockerNetwork);
    cleanups.push(() => network.stop());

    // Les signatures officielles demandent environ 1,1 Gio (tâche 2, F2) ; D-88 retient 1 536 Mio.
    const memory = opts.memoryGb ?? (signatures === 'test' ? 0.5 : 1.5);
    const quota = { cpu: 1, memory };
    const container = await new HardenedContainer(CLAMAV_IMAGE)
      .withResourcesQuota(quota)
      .noSwap(memory)
      .withEntrypoint([...CLAMD_ENTRYPOINT])
      .withUser(CLAMD_USER)
      .withDroppedCapabilities('ALL')
      .withSecurityOpt('no-new-privileges:true')
      .readOnlyRoot()
      // Remplace la sonde de l'image (`nc localhost`, IPv6 d'abord : elle échoue, tâche 2, F1).
      .withHealthCheck({
        test: ['CMD-SHELL', CLAMD_HEALTHCHECK],
        interval: 1000,
        timeout: 10_000,
        retries: 120,
      })
      .withNetwork(network)
      .withTmpFs({ [CLAMD_TEMP_DIR]: 'rw,uid=100,gid=101,mode=0755' })
      .withBindMounts([
        { source: signaturesDir, target: '/var/lib/clamav', mode: 'ro' },
        { source: CLAMD_CONF_FILE, target: '/etc/clamav/clamd.conf', mode: 'ro' },
      ])
      .start();
    cleanups.push(() => container.stop());

    const url = `tcp://${container.getIpAddress(name)}:3310`;
    const deadline = Date.now() + 120_000;
    while (!(await clamdIsHealthy(url))) {
      if (Date.now() > deadline) throw new Error('clamd: ne détecte pas EICAR après 120 s');
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    return { url, container, networkName: name, healthcheck: CLAMD_HEALTHCHECK, stop: close };
  } catch (error) {
    await close();
    throw error;
  }
}
