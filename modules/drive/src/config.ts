// Configuration du drive : stockage S3, lu par core et par le worker ; éditeur Office et origine de contenu, lus par core.
// Une erreur ne cite que le nom des variables, jamais leur valeur (secret).
import { ConfigError, loadConfig } from '@newgate/platform';
import { z } from 'zod';
import type { S3BlobStorageConfig } from './infra/s3/blob-storage.ts';

const schema = z.object({
  NEWGATE_S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
  NEWGATE_S3_REGION: z.string().min(1).default('us-east-1'),
  NEWGATE_S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  NEWGATE_S3_ACCESS_KEY_ID: z.string().min(1),
  NEWGATE_S3_SECRET_ACCESS_KEY: z.string().min(1),
});

export function loadDriveStorageConfig(
  env: Record<string, string | undefined> = process.env,
): S3BlobStorageConfig {
  const c = loadConfig(schema, env);
  return {
    endpoint: c.NEWGATE_S3_ENDPOINT,
    region: c.NEWGATE_S3_REGION,
    bucket: c.NEWGATE_S3_BUCKET,
    accessKeyId: c.NEWGATE_S3_ACCESS_KEY_ID,
    secretAccessKey: c.NEWGATE_S3_SECRET_ACCESS_KEY,
  };
}

export interface OfficeConfig {
  /** Origine de l'éditeur, vue par le navigateur. */
  publicUrl: string;
  /** Adresse de l'éditeur, vue par core (découverte). */
  internalUrl: string;
  /** Adresse de core, vue par l'éditeur : elle entre dans la signature de ses demandes. */
  wopiUrl: string;
  /** Origine de l'appli, seule à dialoguer avec la page de l'éditeur. */
  appUrl: string;
}

const originOf = (protocols: readonly string[]) =>
  z
    .string()
    .transform((value) => value.replace(/\/$/, ''))
    .refine((value) => {
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return protocols.includes(url.protocol) && url.origin === value;
    });

const officeSchema = z.object({
  NEWGATE_OFFICE_PUBLIC_URL: originOf(['https:']),
  NEWGATE_OFFICE_INTERNAL_URL: originOf(['http:', 'https:']),
  NEWGATE_OFFICE_WOPI_URL: originOf(['http:', 'https:']),
  NEWGATE_APP_URL: originOf(['https:']),
});

/** Éditeur Office (D-85), tout ou rien : null si aucune variable `NEWGATE_OFFICE_*` n'a de valeur. */
export function loadOfficeConfig(
  env: Record<string, string | undefined> = process.env,
): OfficeConfig | null {
  const { NEWGATE_OFFICE_PUBLIC_URL, NEWGATE_OFFICE_INTERNAL_URL, NEWGATE_OFFICE_WOPI_URL } = env;
  const given = [NEWGATE_OFFICE_PUBLIC_URL, NEWGATE_OFFICE_INTERNAL_URL, NEWGATE_OFFICE_WOPI_URL];
  if (given.every((value) => (value ?? '') === '')) return null;
  const c = loadConfig(officeSchema, env);
  if (c.NEWGATE_OFFICE_PUBLIC_URL === c.NEWGATE_APP_URL) {
    throw new ConfigError([
      {
        key: 'NEWGATE_OFFICE_PUBLIC_URL',
        message: 'origine distincte de NEWGATE_APP_URL attendue',
      },
    ]);
  }
  return {
    publicUrl: c.NEWGATE_OFFICE_PUBLIC_URL,
    internalUrl: c.NEWGATE_OFFICE_INTERNAL_URL,
    wopiUrl: c.NEWGATE_OFFICE_WOPI_URL,
    appUrl: c.NEWGATE_APP_URL,
  };
}

const contentSchema = z.object({
  NEWGATE_CONTENT_URL: originOf(['https:']),
  NEWGATE_APP_URL: originOf(['https:']),
});

/**
 * Origine de contenu des aperçus (D-94), la même que celle des messages (D-77) : null si elle n'est pas donnée,
 * et il n'y a alors pas d'aperçu. Jamais l'origine de l'appli.
 */
export function loadContentOrigin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  if ((env.NEWGATE_CONTENT_URL ?? '') === '') return null;
  const c = loadConfig(contentSchema, env);
  if (c.NEWGATE_CONTENT_URL === c.NEWGATE_APP_URL) {
    throw new ConfigError([
      { key: 'NEWGATE_CONTENT_URL', message: 'origine distincte de NEWGATE_APP_URL attendue' },
    ]);
  }
  return c.NEWGATE_CONTENT_URL;
}
