// Processus core : configuration, démarrage, arrêt propre sur SIGTERM/SIGINT ; ou `admin <commande>`.
import { ConfigError, createLogger } from '@newgate/platform';
import { type CoreConfig, loadCoreConfig, startCore } from './server.ts';

// `core admin <commande>` : commandes d'administration (bootstrap, migrate…), puis sortie.
if (process.argv[2] === 'admin') {
  const { runAdmin } = await import('./admin/cli.ts');
  process.exit(await runAdmin(process.argv.slice(3)));
}

const boot = createLogger({ name: 'core' });

let config: CoreConfig;
try {
  config = loadCoreConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    boot.fatal({ issues: error.issues }, 'configuration invalide');
    process.exit(1);
  }
  throw error;
}

const logger = createLogger({ name: 'core', level: config.logLevel });
const server = await startCore(config, { logger });
logger.info({ url: server.url, modules: config.modules }, 'core démarré');

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'arrêt de core');
  await server.close();
  process.exit(0);
}
process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
