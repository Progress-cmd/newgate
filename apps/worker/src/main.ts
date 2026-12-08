// Processus worker : un relais par module activé, boucle jusqu'à SIGTERM/SIGINT.
import { createS3BlobStorage } from '@newgate/module-drive';
import { ConfigError, createLogger, createOutboxRelay } from '@newgate/platform';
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
const worker = createWorker({ sources, handlers: createHandlers({ storage }), logger });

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
storage?.close();
logger.info('worker arrêté');
