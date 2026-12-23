import {
  loadContentOrigin,
  loadDriveStorageConfig,
  loadOfficeConfig,
  type OfficeConfig,
  type S3BlobStorageConfig,
} from '@newgate/module-drive';
import { type EmailConfig, loadEmailConfig } from '@newgate/module-email';
import { loadMailConfig, type MailConfig } from '@newgate/module-mail';
import {
  ConfigError,
  type ConfigIssue,
  isPrivateIpv4Cidr,
  loadConfig,
  moduleDatabaseUrls,
  parseModuleList,
} from '@newgate/platform';
import { z } from 'zod';
import {
  CORE_MODULE_NAMES,
  DEFAULT_CORE_MODULES,
  MODULE_REQUIREMENTS,
  MODULES_WITHOUT_DATABASE,
} from './modules.ts';

export interface CoreConfig {
  modules: string[];
  databaseUrls: Record<string, string>;
  oidc: { issuer: string; audience: string; discoveryBase?: string };
  http: { host: string; port: number };
  /** Proxies (CIDR privés) dont l'en-tête X-Forwarded-For est cru (D-51). */
  trustedProxies: string[];
  logLevel: string;
  /**
   * Stockage et plafond de taille du drive, quand il est activé (D-42, D-47), et origine de contenu des aperçus,
   * partagée avec le webmail : sans elle, pas d'aperçu (D-94).
   */
  drive: { storage: S3BlobStorageConfig; maxUploadBytes: number; contentUrl?: string } | null;
  /** Éditeur Office, facultatif, quand drive est activé (D-85). */
  office: OfficeConfig | null;
  /** Stalwart, jetons dérivés et hôte DAV, quand mail est activé (D-60, D-61, D-69). */
  mail: MailConfig | null;
  /** Origines de l'appli et du contenu des messages, quand email est activé (D-77). */
  email: EmailConfig | null;
}

/** Plafond de déploiement par défaut d'un fichier : 20 Gio (D-47). */
export const DEFAULT_MAX_UPLOAD_BYTES = 20 * 2 ** 30;

const driveSchema = z.object({
  NEWGATE_DRIVE_MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER)
    .default(DEFAULT_MAX_UPLOAD_BYTES),
});

const schema = z.object({
  NEWGATE_OIDC_ISSUER: z.url({ protocol: /^https$/ }),
  NEWGATE_OIDC_AUDIENCE: z.string().min(1).default('newgate-api'),
  // Découverte OIDC par l'adresse interne du realm (réseau Docker), l'émetteur restant public.
  NEWGATE_OIDC_DISCOVERY_BASE: z.url({ protocol: /^https?$/ }).optional(),
  NEWGATE_HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  NEWGATE_HTTP_PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  NEWGATE_TRUSTED_PROXIES: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .refine(
      (blocks) => blocks.every(isPrivateIpv4Cidr),
      'blocs CIDR privés (RFC 1918) d’au plus /8',
    ),
  NEWGATE_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

/** Configuration de core, lue dans l'environnement. Lève ConfigError sans jamais citer de valeur. */
export function loadCoreConfig(env: Record<string, string | undefined> = process.env): CoreConfig {
  const modules = parseModuleList(env.NEWGATE_MODULES, {
    available: CORE_MODULE_NAMES,
    requires: MODULE_REQUIREMENTS,
    fallback: DEFAULT_CORE_MODULES,
  });
  // Toutes les erreurs de configuration d'un coup, plutôt qu'une par démarrage.
  const issues: ConfigIssue[] = [];
  const attempt = <T>(read: () => T): T | null => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      issues.push(...error.issues);
      return null;
    }
  };
  const base = attempt(() => loadConfig(schema, env));
  const withDatabase = modules.filter((m) => !MODULES_WITHOUT_DATABASE.includes(m));
  const databaseUrls = attempt(() => moduleDatabaseUrls(env, withDatabase, 'NEWGATE_DATABASE_URL'));
  const withDrive = modules.includes('drive');
  const storage = withDrive ? attempt(() => loadDriveStorageConfig(env)) : null;
  const cap = withDrive ? attempt(() => loadConfig(driveSchema, env)) : null;
  const contentUrl = withDrive ? attempt(() => loadContentOrigin(env)) : null;
  const drive =
    storage === null || cap === null
      ? null
      : {
          storage,
          maxUploadBytes: cap.NEWGATE_DRIVE_MAX_UPLOAD_BYTES,
          ...(contentUrl === null ? {} : { contentUrl }),
        };
  const office = withDrive ? attempt(() => loadOfficeConfig(env)) : null;
  const mail = modules.includes('mail') ? attempt(() => loadMailConfig(env)) : null;
  const email = modules.includes('email') ? attempt(() => loadEmailConfig(env)) : null;
  if (base === null || databaseUrls === null || issues.length > 0) throw new ConfigError(issues);
  return {
    modules,
    databaseUrls,
    oidc: {
      issuer: base.NEWGATE_OIDC_ISSUER,
      audience: base.NEWGATE_OIDC_AUDIENCE,
      ...(base.NEWGATE_OIDC_DISCOVERY_BASE === undefined
        ? {}
        : { discoveryBase: base.NEWGATE_OIDC_DISCOVERY_BASE.replace(/\/+$/, '') }),
    },
    http: { host: base.NEWGATE_HTTP_HOST, port: base.NEWGATE_HTTP_PORT },
    trustedProxies: base.NEWGATE_TRUSTED_PROXIES,
    logLevel: base.NEWGATE_LOG_LEVEL,
    mail,
    email,
    office,
    drive,
  };
}
