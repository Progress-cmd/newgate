// Processus worker : un relais par module activé, boucle jusqu'à SIGTERM/SIGINT.
import {
  createClamdScanner,
  createDriveScanHandlers,
  createS3BlobStorage,
  SCAN_EVENT_TYPES,
} from '@newgate/module-drive';
import {
  ConfigError,
  createLogger,
  createModuleDatabase,
  createOutboxRelay,
} from '@newgate/platform';
import { assertScanRole } from './scan-role.ts';
import { createHandlers, createWorker, loadWorkerConfig, type WorkerConfig } from './worker.ts';

const boot = createLogger({ name: 'worker' });

let config: WorkerConfig;
try {
  config = loadWorkerConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    boot.fatal({ issues: error.issues }, 'configuration invalide');
    process.exit(1);
  }
  throw error;
}

const logger = createLogger({ name: 'worker', level: config.logLevel });
const sources = config.modules.map((module) => {
  const connectionString = config.relayUrls[module];
  if (connectionString === undefined) throw new Error(`URL de relais absente pour ${module}`);
  return { module, relay: createOutboxRelay({ module, connectionString }) };
});
const storage = config.storage === null ? null : createS3BlobStorage(config.storage);

// Analyse antivirus (D-89) : voie à part, rôle `ngw_drive`. Sans elle, les événements d'analyse attendent (jamais
// acquittés) et les contenus restent `pending`.
const scanDb =
  storage === null || config.scan === null
    ? null
    : createModuleDatabase({
        module: 'drive',
        connectionString: config.scan.databaseUrl,
        poolSize: 2,
        logger,
      });
if (scanDb !== null) {
  try {
    await assertScanRole(scanDb, 'drive', 'NEWGATE_WORKER_DATABASE_URL_DRIVE');
  } catch (error) {
    // Le message nomme la variable, jamais sa valeur.
    boot.fatal(
      { error: error instanceof Error ? error.message : 'erreur' },
      'configuration invalide',
    );
    process.exit(1);
  }
}
const scan =
  storage === null || config.scan === null || scanDb === null
    ? null
    : createDriveScanHandlers({
        db: scanDb,
        storage,
        scanner: createClamdScanner({ url: config.scan.clamdUrl }),
        maxBytes: config.scan.maxBytes,
        logger,
      });
if (storage !== null && scan === null) {
  logger.warn(
    'analyse antivirus non configurée (NEWGATE_CLAMD_URL) : aucun contenu ne sera analysé, ils restent en attente',
  );
}
const worker = createWorker({
  sources,
  handlers: createHandlers({ storage, scan: scan?.handlers ?? null }),
  logger,
  ...(scan === null
    ? storage === null
      ? {}
      : { reservedTypes: SCAN_EVENT_TYPES }
    : { lanes: [scan.lane] }),
});

const controller = new AbortController();
process.on('SIGTERM', () => {
  controller.abort();
});
process.on('SIGINT', () => {
  controller.abort();
});

logger.info({ modules: config.modules, pollMs: config.pollMs }, 'worker démarré');
await worker.run({ signal: controller.signal, pollMs: config.pollMs });
await Promise.all(sources.map((s) => s.relay.close()));
await scanDb?.close();
storage?.close();
logger.info('worker arrêté');
