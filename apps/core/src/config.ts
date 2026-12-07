import { loadConfig, moduleDatabaseUrls, parseModuleList } from '@newgate/platform';
import { z } from 'zod';
import { CORE_MODULE_NAMES, MODULE_REQUIREMENTS } from './modules.ts';

export interface CoreConfig {
  modules: string[];
  databaseUrls: Record<string, string>;
  oidc: { issuer: string; audience: string };
  http: { host: string; port: number };
  logLevel: string;
}

const schema = z.object({
  NEWGATE_OIDC_ISSUER: z.url({ protocol: /^https$/ }),
  NEWGATE_OIDC_AUDIENCE: z.string().min(1).default('newgate-api'),
  NEWGATE_HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  NEWGATE_HTTP_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  NEWGATE_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

/** Configuration de core, lue dans l'environnement. Lève ConfigError sans jamais citer de valeur. */
export function loadCoreConfig(env: Record<string, string | undefined> = process.env): CoreConfig {
  const modules = parseModuleList(env.NEWGATE_MODULES, {
    available: CORE_MODULE_NAMES,
    requires: MODULE_REQUIREMENTS,
    fallback: CORE_MODULE_NAMES,
  });
  const base = loadConfig(schema, env);
  return {
    modules,
    databaseUrls: moduleDatabaseUrls(env, modules, 'NEWGATE_DATABASE_URL'),
    oidc: { issuer: base.NEWGATE_OIDC_ISSUER, audience: base.NEWGATE_OIDC_AUDIENCE },
    http: { host: base.NEWGATE_HTTP_HOST, port: base.NEWGATE_HTTP_PORT },
    logLevel: base.NEWGATE_LOG_LEVEL,
  };
}
