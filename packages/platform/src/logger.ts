import { pino, type DestinationStream, type Logger } from 'pino';

const SENSITIVE = ['password', 'token', 'secret', 'authorization', 'cookie'];

export const REDACTED_PATHS: readonly string[] = [
  ...SENSITIVE,
  ...SENSITIVE.map((key) => `*.${key}`),
  'req.headers.authorization',
  'req.headers.cookie',
];

/**
 * Secrets reconnaissables à leur forme, masqués dans chaque ligne écrite, quel que soit le champ :
 * mots de passe d'application de Stalwart (D-62) et jetons JWT (accès, dérivés), T14.
 */
const SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/app_[A-Za-z0-9]{36}/g, 'app_[REDACTED]'],
  [/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]*/g, '[REDACTED_JWT]'],
];

export function scrubSecrets(line: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, mask]) => out.replace(pattern, mask), line);
}

export function createLogger(opts: {
  name: string;
  level?: string;
  destination?: DestinationStream;
}): Logger {
  return pino(
    {
      name: opts.name,
      level: opts.level ?? 'info',
      redact: { paths: [...REDACTED_PATHS], censor: '[REDACTED]' },
      hooks: { streamWrite: scrubSecrets },
    },
    opts.destination,
  );
}
