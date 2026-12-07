import { pino, type DestinationStream, type Logger } from 'pino';

const SENSITIVE = ['password', 'token', 'secret', 'authorization', 'cookie'];

export const REDACTED_PATHS: readonly string[] = [
  ...SENSITIVE,
  ...SENSITIVE.map((key) => `*.${key}`),
  'req.headers.authorization',
  'req.headers.cookie',
];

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
    },
    opts.destination,
  );
}
