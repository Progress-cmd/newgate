import {
  loadDriveStorageConfig,
  parseClamdUrl,
  type S3BlobStorageConfig,
} from '@newgate/module-drive';
import {
  type ConfigIssue,
  ConfigError,
  loadConfig,
  moduleDatabaseUrls,
  parseModuleList,
} from '@newgate/platform';
import { z } from 'zod';

/** Modules dont le worker peut relayer l'outbox (ordre des couches). */
export const WORKER_MODULE_NAMES: readonly string[] = [
  'tenancy',
  'identity',
  'authz',
  'drive',
  'mail',
  'email',
];

/** Modules sans table ni outbox (D-58) : admis dans NEWGATE_MODULES, que core et le worker partagent, puis ignorés. */
export const MODULES_WITHOUT_OUTBOX: readonly string[] = ['calendar', 'contacts'];

/**
 * L'analyse des contenus est exigée au démarrage quand `drive` est activé (D-88, D-89) : toute stack rendue donne
 * `clamd` (`NEWGATE_CLAMD_URL`) et le rôle d'analyse (`NEWGATE_WORKER_DATABASE_URL_DRIVE`), la pile de dev aussi, et
 * `deploy.sh` refuse de démarrer sans eux. Un worker qui démarrerait sans analyse laisserait tous les contenus
 * `pending`, jamais `clean`, en silence : mieux vaut qu'il refuse de démarrer en nommant la variable absente.
 * `requireScan: false` ne sert qu'aux tests.
 */
export const SCAN_REQUIRED = true;

/** Plafond de `NEWGATE_SCAN_MAX_BYTES` : `StreamMaxLength` de clamd (D-88, D-89). */
const SCAN_MAX_BYTES_LIMIT = 1024 ** 3;

export interface ScanConfig {
  /** Connexion du rôle d'analyse `ngw_drive`, jamais `ng_drive` (D-89). */
  databaseUrl: string;
  /** `tcp://hôte:port` de clamd. */
  clamdUrl: string;
  /** Au-delà : `unscannable` / `too_large`, rien n'est envoyé à clamd. */
  maxBytes: number;
}

export interface WorkerConfig {
  modules: string[];
  relayUrls: Record<string, string>;
  /** Stockage S3, exigé quand drive est activé (effacement des contenus, D-48). */
  storage: S3BlobStorageConfig | null;
  /** Analyse antivirus des contenus, quand drive est activé et configuré (D-89). */
  scan: ScanConfig | null;
  pollMs: number;
  logLevel: string;
}

const schema = z.object({
  NEWGATE_SCAN_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .max(SCAN_MAX_BYTES_LIMIT)
    .default(SCAN_MAX_BYTES_LIMIT),
  NEWGATE_WORKER_POLL_MS: z.coerce.number().int().min(10).max(60_000).default(1000),
  NEWGATE_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

/** Configuration du worker. Le relais n'appelle pas d'API de module : pas de contrainte de dépendance. */
export function loadWorkerConfig(
  env: Record<string, string | undefined> = process.env,
  opts: { requireScan?: boolean } = {},
): WorkerConfig {
  const modules = parseModuleList(env.NEWGATE_MODULES, {
    available: [...WORKER_MODULE_NAMES, ...MODULES_WITHOUT_OUTBOX],
    requires: {},
    fallback: WORKER_MODULE_NAMES,
  }).filter((m) => !MODULES_WITHOUT_OUTBOX.includes(m));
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
  const relayUrls = attempt(() => moduleDatabaseUrls(env, modules, 'NEWGATE_RELAY_DATABASE_URL'));
  const storage = modules.includes('drive') ? attempt(() => loadDriveStorageConfig(env)) : null;
  const scan =
    base !== null && modules.includes('drive')
      ? readScanConfig(env, base.NEWGATE_SCAN_MAX_BYTES, opts.requireScan ?? SCAN_REQUIRED, issues)
      : null;
  if (base === null || relayUrls === null || issues.length > 0) throw new ConfigError(issues);
  return {
    modules,
    relayUrls,
    storage,
    scan,
    pollMs: base.NEWGATE_WORKER_POLL_MS,
    logLevel: base.NEWGATE_LOG_LEVEL,
  };
}

/**
 * Adresse de clamd et rôle d'analyse : les deux ensemble ou aucun. Les messages ne citent jamais les valeurs (elles
 * peuvent porter un mot de passe).
 */
function readScanConfig(
  env: Record<string, string | undefined>,
  maxBytes: number,
  required: boolean,
  issues: ConfigIssue[],
): ScanConfig | null {
  const databaseUrl = env.NEWGATE_WORKER_DATABASE_URL_DRIVE;
  const clamdUrl = env.NEWGATE_CLAMD_URL;
  if (databaseUrl === undefined && clamdUrl === undefined && !required) return null;
  const before = issues.length;
  if (databaseUrl === undefined) {
    issues.push({ key: 'NEWGATE_WORKER_DATABASE_URL_DRIVE', message: 'missing' });
  } else if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    issues.push({ key: 'NEWGATE_WORKER_DATABASE_URL_DRIVE', message: 'invalid_format' });
  }
  if (clamdUrl === undefined) {
    issues.push({ key: 'NEWGATE_CLAMD_URL', message: 'missing' });
  } else {
    try {
      parseClamdUrl(clamdUrl);
    } catch {
      issues.push({ key: 'NEWGATE_CLAMD_URL', message: 'invalid_format' });
    }
  }
  if (issues.length > before || databaseUrl === undefined || clamdUrl === undefined) return null;
  return { databaseUrl, clamdUrl, maxBytes };
}
