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
  /** Clé privée ES256 des jetons dérivés (secret persistant, D-69) : fichier en dev, variable en production. */
  privateKey: JWK;
  /** Domaine technique des comptes (E6). */
  accountDomain: string;
  /** URL publique de l'hôte DAV (D-63). */
  davUrl: string;
  /** Domaines des adresses lisibles, le principal d'abord (D-74) ; vide sans mail. */
  mailDomains: string[];
  /** Tenants dont les membres peuvent créer des adresses (`mail.openTo`, D-105) ; aucun par défaut. */
  addressesOpenTo: string[];
  /** Adresses attribuées par `instance.yaml` : ni créées, ni retirées dans l'appli. */
  managedAddresses: string[];
}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** Liste séparée par des virgules, vide par défaut. */
const list = (item: z.ZodType<string, string>) =>
  z
    .string()
    .transform((value) => (value === '' ? [] : value.split(',')))
    .pipe(z.array(item))
    .default([]);

const schema = z.object({
  NEWGATE_STALWART_JMAP_URL: z.url({ protocol: /^https?$/ }),
  NEWGATE_STALWART_ISSUER: z.url({ protocol: /^https?$/ }),
  // Une seule source : un fichier (dev) ou la clé JWK elle-même (env_file de la stack, tâche 13).
  NEWGATE_STALWART_TOKEN_KEY_FILE: z.string().min(1).optional(),
  NEWGATE_STALWART_TOKEN_KEY: z.string().min(1).optional(),
  NEWGATE_STALWART_ACCOUNT_DOMAIN: z.string().regex(HOST),
  NEWGATE_MAIL_DOMAINS: list(z.string().regex(HOST)),
  NEWGATE_MAIL_OPEN_TO: list(z.uuid()),
  NEWGATE_MAIL_MANAGED_ADDRESSES: list(z.string().regex(/^[^@\s]+@[^@\s]+$/)),
  NEWGATE_DAV_URL: z.url({ protocol: /^https$/ }),
});

const keySchema = z
  .object({ kty: z.literal('EC'), crv: z.literal('P-256'), d: z.string(), kid: z.string().min(1) })
  .loose();

/** Lève ConfigError sans jamais citer de valeur ni le contenu de la clé. */
export function loadMailConfig(env: Record<string, string | undefined>): MailConfig {
  const base = loadConfig(schema, env);
  const file = base.NEWGATE_STALWART_TOKEN_KEY_FILE;
  const inline = base.NEWGATE_STALWART_TOKEN_KEY;
  if ((file === undefined) === (inline === undefined)) {
    throw new ConfigError([
      {
        key: 'NEWGATE_STALWART_TOKEN_KEY',
        message: 'une seule source attendue : NEWGATE_STALWART_TOKEN_KEY ou _FILE',
      },
    ]);
  }
  let privateKey: JWK;
  try {
    privateKey = keySchema.parse(JSON.parse(inline ?? readFileSync(file ?? '', 'utf8')));
  } catch {
    throw new ConfigError([
      {
        key:
          inline === undefined ? 'NEWGATE_STALWART_TOKEN_KEY_FILE' : 'NEWGATE_STALWART_TOKEN_KEY',
        message: 'clé illisible ou clé privée EC P-256 sans kid',
      },
    ]);
  }
  return {
    jmapUrl: base.NEWGATE_STALWART_JMAP_URL.replace(/\/+$/, ''),
    issuerUrl: base.NEWGATE_STALWART_ISSUER.replace(/\/+$/, ''),
    privateKey,
    accountDomain: base.NEWGATE_STALWART_ACCOUNT_DOMAIN,
    davUrl: base.NEWGATE_DAV_URL.replace(/\/+$/, ''),
    mailDomains: base.NEWGATE_MAIL_DOMAINS,
    addressesOpenTo: base.NEWGATE_MAIL_OPEN_TO,
    managedAddresses: base.NEWGATE_MAIL_MANAGED_ADDRESSES,
  };
}
