// Jetons dérivés de core pour Stalwart (D-61, D-68, D-69) : ES256, 60 s, une portée, un compte.
// La clé privée est un secret persistant à kid stable : Stalwart ne relit le JWKS qu'à son
// démarrage (fait 9).
import { randomUUID } from 'node:crypto';
import { importJWK, type JWK, SignJWT } from 'jose';
import type { MailScope } from '../domain/calls.ts';

export const STALWART_AUDIENCE = 'newgate-stalwart';
export const STALWART_CLIENT_ID = 'newgate-core';
export const TOKEN_TTL_SECONDS = 60;

const SCOPE_NAMES: Readonly<Record<MailScope, string>> = {
  calendars: 'urn:ietf:params:oauth:scope:calendars',
  contacts: 'urn:ietf:params:oauth:scope:contacts',
  mail: 'urn:ietf:params:oauth:scope:mail',
  security: 'urn:stalwart:oauth:scope:security',
};

/** Seule combinaison de plusieurs portées : créer un mot de passe d'application (D-68, D-75). */
const APP_PASSWORD_SCOPES = ['calendars', 'contacts', 'mail', 'security'];

export interface TokenIssuer {
  /** `sub` est un nom de compte `<uuid>@<domaine technique>` ; une portée, ou les quatre de D-75. */
  sign(accountName: string, scopes: readonly MailScope[]): Promise<string>;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function createTokenIssuer(opts: {
  issuerUrl: string;
  accountDomain: string;
  privateKey: JWK;
}): TokenIssuer {
  const { privateKey: jwk } = opts;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || typeof jwk.d !== 'string') {
    throw new Error('la clé des jetons dérivés doit être une clé privée EC P-256');
  }
  if (typeof jwk.kid !== 'string' || jwk.kid === '') {
    throw new Error('la clé des jetons dérivés doit porter un kid');
  }
  const kid = jwk.kid;
  // Importée une fois, au premier jeton.
  let key: ReturnType<typeof importJWK> | undefined;
  const accountPattern = new RegExp(`^${UUID}@${escape(opts.accountDomain)}$`);

  return {
    async sign(accountName, scopes) {
      if (!accountPattern.test(accountName)) throw new Error('nom de compte invalide');
      const sorted = [...scopes].sort();
      const single = sorted.length === 1 && Object.hasOwn(SCOPE_NAMES, sorted[0] ?? '');
      const appPassword = sorted.join(' ') === APP_PASSWORD_SCOPES.join(' ');
      if (!single && !appPassword) throw new Error('combinaison de portées refusée');
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        scope: sorted.map((s) => SCOPE_NAMES[s]).join(' '),
        client_id: STALWART_CLIENT_ID,
      })
        .setProtectedHeader({ alg: 'ES256', typ: 'at+jwt', kid })
        .setIssuer(opts.issuerUrl)
        .setSubject(accountName)
        .setAudience(STALWART_AUDIENCE)
        .setIssuedAt(now)
        .setExpirationTime(now + TOKEN_TTL_SECONDS)
        .setJti(randomUUID())
        .sign(await (key ??= importJWK(jwk, 'ES256')));
    },
  };
}
