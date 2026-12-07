import { ConfigError, type ConfigIssue } from './config.ts';

const KEY = 'NEWGATE_MODULES';

/**
 * Modules activés (`NEWGATE_MODULES`, liste séparée par des virgules). Renvoie les modules dans l'ordre
 * de `available` (ordre des couches), sans doublon. Refuse un module inconnu ou une dépendance absente.
 */
export function parseModuleList(
  raw: string | undefined,
  opts: {
    available: readonly string[];
    requires: Readonly<Record<string, readonly string[]>>;
    fallback: readonly string[];
  },
): string[] {
  const names =
    raw === undefined || raw.trim() === ''
      ? opts.fallback
      : raw
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s !== '');
  // Le nom reçu n'est pas cité : la variable peut contenir une valeur inattendue (secret collé par erreur).
  if (names.some((n) => !opts.available.includes(n))) {
    throw new ConfigError([{ key: KEY, message: 'unknown module' }]);
  }
  const enabled = opts.available.filter((m) => names.includes(m));
  const issues: ConfigIssue[] = [];
  for (const module of enabled) {
    for (const dependency of opts.requires[module] ?? []) {
      if (!enabled.includes(dependency)) {
        issues.push({ key: KEY, message: `${module} requires ${dependency}` });
      }
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);
  return enabled;
}

/** Une URL Postgres par module : `<prefix>_<MODULE>`. Toutes les clés manquantes sont listées, sans valeur. */
export function moduleDatabaseUrls(
  env: Readonly<Record<string, string | undefined>>,
  modules: readonly string[],
  prefix: 'NEWGATE_DATABASE_URL' | 'NEWGATE_RELAY_DATABASE_URL',
): Record<string, string> {
  const urls: Record<string, string> = {};
  const issues: ConfigIssue[] = [];
  for (const module of modules) {
    const key = `${prefix}_${module.toUpperCase()}`;
    const value = env[key];
    if (value === undefined || !/^postgres(ql)?:\/\//.test(value)) {
      issues.push({ key, message: value === undefined ? 'missing' : 'invalid_format' });
    } else {
      urls[module] = value;
    }
  }
  if (issues.length > 0) throw new ConfigError(issues);
  return urls;
}
