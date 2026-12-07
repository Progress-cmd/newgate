// Point d'entrée de @newgate/core : démarrage du serveur (main.ts, outils de la pile de dev).
import { createLogger, createModuleDatabase } from '@newgate/platform';
import { createTokenVerifier, discoverTokenKeys } from '@newgate/platform/http';
import type { Logger } from 'pino';
import { buildCoreApp } from './app.ts';
import type { CoreConfig } from './config.ts';
import { composeModules } from './modules.ts';

export { type CoreConfig, loadCoreConfig } from './config.ts';

export interface RunningCore {
  url: string;
  /** Arrête d'accepter des requêtes, termine celles en cours, puis ferme les bases. */
  close(): Promise<void>;
}

export async function startCore(
  config: CoreConfig,
  opts: { fetch?: typeof fetch; logger?: Logger } = {},
): Promise<RunningCore> {
  const logger = opts.logger ?? createLogger({ name: 'core', level: config.logLevel });
  const keys = await discoverTokenKeys({
    issuer: config.oidc.issuer,
    ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
  });
  const verifier = createTokenVerifier({
    issuer: config.oidc.issuer,
    audience: config.oidc.audience,
    keys,
  });
  const modules = composeModules(config.modules, (module) => {
    const connectionString = config.databaseUrls[module];
    if (connectionString === undefined) throw new Error(`URL de base absente pour ${module}`);
    return createModuleDatabase({ module, connectionString, logger: logger.child({ module }) });
  });
  const closeDatabases = () => Promise.all(modules.databases.map((db) => db.close()));
  try {
    const app = await buildCoreApp({ modules, verifier, logger });
    await app.listen({ host: config.http.host, port: config.http.port });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : config.http.port;
    return {
      url: `http://${config.http.host.includes(':') ? `[${config.http.host}]` : config.http.host}:${String(port)}`,
      async close() {
        await app.close();
        await closeDatabases();
      },
    };
  } catch (error) {
    await closeDatabases();
    throw error;
  }
}
