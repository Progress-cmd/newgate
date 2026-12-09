// Configuration du module mail, lue dans l'environnement de core (D-60, D-61, D-69).
import { readFileSync } from 'node:fs';
import { ConfigError, loadConfig } from '@newgate/platform';
import type { JWK } from 'jose';
import { z } from 'zod';

export interface MailConfig {
  /** Base interne de Stalwart (http://newgate-stalwart:8080 en production, D-60). */
  jmapUrl: string;
  /** Émetteur des jetons dérivés, tel que Stalwart le connaît (D-69). */
  issuerUrl: string;
  /** Clé privée ES256 des jetons dérivés, lue dans un fichier (secret persistant, D-69). */
  privateKey: JWK;
  /** Domaine technique des comptes (E6). */
  accountDomain: string;
  /** URL publique de l'hôte DAV (D-63). */
  davUrl: string;
}

const schema = z.object({
  NEWGATE_STALWART_JMAP_URL: z.url({ protocol: /^https?$/ }),
  NEWGATE_STALWART_ISSUER: z.url({ protocol: /^https?$/ }),
  NEWGATE_STALWART_TOKEN_KEY_FILE: z.string().min(1),
  NEWGATE_STALWART_ACCOUNT_DOMAIN: z
    .string()
    .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/),
  NEWGATE_DAV_URL: z.url({ protocol: /^https$/ }),
});

const keySchema = z
  .object({ kty: z.literal('EC'), crv: z.literal('P-256'), d: z.string(), kid: z.string().min(1) })
  .loose();

/** Lève ConfigError sans jamais citer de valeur ni le contenu de la clé. */
export function loadMailConfig(env: Record<string, string | undefined>): MailConfig {
  const base = loadConfig(schema, env);
  let privateKey: JWK;
  try {
    privateKey = keySchema.parse(
      JSON.parse(readFileSync(base.NEWGATE_STALWART_TOKEN_KEY_FILE, 'utf8')),
    );
  } catch {
    throw new ConfigError([
      {
        key: 'NEWGATE_STALWART_TOKEN_KEY_FILE',
        message: 'fichier illisible ou clé privée EC P-256 sans kid',
      },
    ]);
  }
  return {
    jmapUrl: base.NEWGATE_STALWART_JMAP_URL.replace(/\/+$/, ''),
    issuerUrl: base.NEWGATE_STALWART_ISSUER.replace(/\/+$/, ''),
    privateKey,
    accountDomain: base.NEWGATE_STALWART_ACCOUNT_DOMAIN,
    davUrl: base.NEWGATE_DAV_URL.replace(/\/+$/, ''),
  };
}
