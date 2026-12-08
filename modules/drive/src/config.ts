// Configuration du stockage S3 du drive, lue par core et par le worker. Une erreur ne cite que le
// nom des variables, jamais leur valeur (secret).
import { loadConfig } from '@newgate/platform';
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
