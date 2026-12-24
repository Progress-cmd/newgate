// Point d'entrée de @newgate/core : démarrage du serveur (main.ts, outils de la pile de dev).
import { createS3BlobStorage, type EditableFormats } from '@newgate/module-drive';
import { createLogger, createModuleDatabase } from '@newgate/platform';
import { createTokenVerifier, discoverTokenKeys } from '@newgate/platform/http';
import type { Logger } from 'pino';
import { buildCoreApp } from './app.ts';
import type { CoreConfig } from './config.ts';
import { composeModules } from './modules.ts';

export { type CoreConfig, loadCoreConfig } from './config.ts';

export interface RunningCore {
  url: string;
  /** Arrête d'accepter des requêtes, termine celles en cours, abandonne les travaux, puis ferme les bases. */
  close(): Promise<void>;
}

export async function startCore(
  config: CoreConfig,
  opts: {
    fetch?: typeof fetch;
    logger?: Logger;
    /** Formats ouverts par l'éditeur ; le validateur WOPI de Microsoft exige les siens. */
    officeFormats?: EditableFormats;
  } = {},
): Promise<RunningCore> {
  const logger = opts.logger ?? createLogger({ name: 'core', level: config.logLevel });
  const keys = await discoverTokenKeys({
    issuer: config.oidc.issuer,
    ...(config.oidc.discoveryBase === undefined
      ? {}
      : { discoveryBase: config.oidc.discoveryBase }),
    ...(opts.fetch === undefined ? {} : { fetch: opts.fetch }),
  });
  const verifier = createTokenVerifier({
    issuer: config.oidc.issuer,
    audience: config.oidc.audience,
    keys,
  });
  const storage = config.drive === null ? null : createS3BlobStorage(config.drive.storage);
  const modules = composeModules(
    config.modules,
    (module) => {
      const connectionString = config.databaseUrls[module];
      if (connectionString === undefined) throw new Error(`URL de base absente pour ${module}`);
      return createModuleDatabase({ module, connectionString, logger: logger.child({ module }) });
    },
    storage === null || config.drive === null
      ? undefined
      : {
          storage,
          maxUploadBytes: config.drive.maxUploadBytes,
          ...(config.drive.contentUrl === undefined ? {} : { contentUrl: config.drive.contentUrl }),
          // Le nom seul : le message d'une erreur peut citer un nom de fichier.
          onJobError: (error) => {
            const name = error instanceof Error ? error.name : 'inconnue';
            logger.error({ erreur: name }, 'compression ou extraction interrompue par une erreur');
          },
          ...(config.office === null
            ? {}
            : {
                office: {
                  config: config.office,
                  ...(opts.officeFormats === undefined ? {} : { formats: opts.officeFormats }),
                },
              }),
        },
    config.mail ?? undefined,
    config.email ?? undefined,
  );
  const closeDatabases = async () => {
    await Promise.all(modules.databases.map((db) => db.close()));
    storage?.close();
  };
  try {
    const app = await buildCoreApp({
      modules,
      verifier,
      logger,
      trustedProxies: config.trustedProxies,
    });
    await app.listen({ host: config.http.host, port: config.http.port });
    const address = app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : config.http.port;
    return {
      url: `http://${config.http.host.includes(':') ? `[${config.http.host}]` : config.http.host}:${String(port)}`,
      async close() {
        await app.close();
        await modules.drive?.closeArchiveJobs();
        await closeDatabases();
      },
    };
  } catch (error) {
    await closeDatabases();
    throw error;
  }
}
