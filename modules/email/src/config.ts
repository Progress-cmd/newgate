// Configuration du webmail, lue dans l'environnement de core (D-77).
import { ConfigError, loadConfig } from '@newgate/platform';
import { z } from 'zod';

export interface EmailConfig {
  /** Origine où sont servis les messages HTML et les pièces jointes. */
  contentUrl: string;
  /** Origine de l'interface : la seule qui puisse encadrer un message. */
  appUrl: string;
}

/** Une origine `https://` et rien d'autre : elle est recopiée dans une CSP. */
function isHttpsOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.origin === value;
}

const origin = z
  .string()
  .transform((value) => value.replace(/\/$/, ''))
  .refine(isHttpsOrigin, 'origine https:// seule attendue');

const schema = z.object({ NEWGATE_CONTENT_URL: origin, NEWGATE_APP_URL: origin });

export function loadEmailConfig(env: Record<string, string | undefined>): EmailConfig {
  const { NEWGATE_CONTENT_URL: contentUrl, NEWGATE_APP_URL: appUrl } = loadConfig(schema, env);
  if (contentUrl === appUrl) {
    throw new ConfigError([
      { key: 'NEWGATE_CONTENT_URL', message: 'origine distincte de NEWGATE_APP_URL attendue' },
    ]);
  }
  return { contentUrl, appUrl };
}
