import {
  createRemoteJWKSet,
  customFetch,
  errors as joseErrors,
  jwtVerify,
  type JWTVerifyGetKey,
} from 'jose';
import { parseTenantId, type TenantId } from '../db/tenant.ts';

/** Ce que core retient d'un jeton d'accès vérifié (D-30, D-35). */
export interface AccessTokenClaims {
  subject: string;
  tenantId: TenantId;
  email: string;
  name: string | null;
  /** `auth_time` : dernière vraie connexion (secondes Unix), pour l'authentification récente (D-62). */
  authTime: number | null;
}

export interface TokenVerifier {
  /** Vérifie un jeton d'accès ; rejette avec InvalidTokenError. */
  verify(token: string): Promise<AccessTokenClaims>;
}

/**
 * Jeton refusé. Le message est fixe : la raison (`reason`) ne sert qu'aux journaux de niveau debug
 * et ne doit jamais atteindre la réponse HTTP.
 */
export class InvalidTokenError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super('jeton refusé');
    this.name = 'InvalidTokenError';
    this.reason = reason;
  }
}

/** Signatures asymétriques uniquement : ni `none`, ni HMAC (clé publique utilisée comme secret). */
const ALGORITHMS = ['RS256', 'PS256', 'ES256'];

export function createTokenVerifier(opts: {
  issuer: string;
  audience: string;
  keys: JWTVerifyGetKey;
  clockToleranceSeconds?: number;
}): TokenVerifier {
  return {
    async verify(token) {
      let payload;
      try {
        ({ payload } = await jwtVerify(token, opts.keys, {
          issuer: opts.issuer,
          audience: opts.audience,
          algorithms: ALGORITHMS,
          clockTolerance: opts.clockToleranceSeconds ?? 30,
          requiredClaims: ['exp', 'iat', 'sub'],
        }));
      } catch (error) {
        const reason = error instanceof joseErrors.JOSEError ? error.code : 'ERR_TOKEN_UNREADABLE';
        throw new InvalidTokenError(reason);
      }
      // Un jeton d'identité ou de rafraîchissement Keycloak n'est pas un jeton d'accès.
      if (payload.typ !== 'Bearer') throw new InvalidTokenError('typ');
      const { sub, email, name } = payload;
      if (typeof sub !== 'string' || sub === '') throw new InvalidTokenError('sub');
      if (typeof email !== 'string' || email === '') throw new InvalidTokenError('email');
      let tenantId: TenantId;
      try {
        tenantId = parseTenantId(typeof payload.tenant_id === 'string' ? payload.tenant_id : '');
      } catch {
        throw new InvalidTokenError('tenant_id');
      }
      return {
        subject: sub,
        tenantId,
        email,
        name: typeof name === 'string' && name !== '' ? name : null,
        authTime:
          typeof payload.auth_time === 'number' && Number.isFinite(payload.auth_time)
            ? payload.auth_time
            : null,
      };
    },
  };
}

/**
 * Clés de signature de l'émetteur, obtenues par la découverte OIDC (`/.well-known/openid-configuration`).
 * `discoveryBase` : adresse interne du même realm (ex. `http://keycloak:8080/realms/newgate`), quand
 * l'adresse publique n'est pas joignable depuis le serveur. L'émetteur annoncé doit rester l'émetteur
 * public, et les clés ne viennent que de cette base interne (ou d'une adresse https).
 */
export async function discoverTokenKeys(opts: {
  issuer: string;
  discoveryBase?: string;
  fetch?: typeof fetch;
}): Promise<JWTVerifyGetKey> {
  const doFetch = opts.fetch ?? fetch;
  const base = opts.discoveryBase ?? opts.issuer;
  const response = await doFetch(`${base}/.well-known/openid-configuration`, {
    headers: { accept: 'application/json' },
    redirect: 'error',
  });
  if (!response.ok) {
    throw new Error(`découverte OIDC impossible (HTTP ${String(response.status)})`);
  }
  const doc = (await response.json()) as { issuer?: unknown; jwks_uri?: unknown };
  if (doc.issuer !== opts.issuer) {
    throw new Error('découverte OIDC : issuer différent de celui configuré');
  }
  const trusted = (uri: string) =>
    uri.startsWith('https://') ||
    (opts.discoveryBase !== undefined && uri.startsWith(`${opts.discoveryBase}/`));
  if (typeof doc.jwks_uri !== 'string' || !trusted(doc.jwks_uri)) {
    throw new Error('découverte OIDC : jwks_uri absent ou non https');
  }
  return createRemoteJWKSet(new URL(doc.jwks_uri), { [customFetch]: doFetch });
}
