import type { FastifyRequest } from 'fastify';
import { type AnyFastifyInstance, ProblemError } from './problem.ts';
import { type AccessTokenClaims, InvalidTokenError, type TokenVerifier } from './token.ts';

declare module 'fastify' {
  interface FastifyRequest {
    /** Jeton vérifié de la requête ; `null` sur une route publique. Lire avec `requireAuth`. */
    auth: AccessTokenClaims | null;
  }
  interface FastifyContextConfig {
    /** Route accessible sans jeton. Par défaut, toute route du contexte exige un jeton (D-35). */
    public?: boolean;
  }
}

const BEARER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i;

function unauthenticated(tokenPresent: boolean): ProblemError {
  // RFC 6750 : `error="invalid_token"` seulement si un jeton a été présenté. Jamais la raison du refus.
  const challenge = tokenPresent
    ? 'Bearer realm="newgate", error="invalid_token"'
    : 'Bearer realm="newgate"';
  return new ProblemError({
    status: 401,
    slug: 'unauthenticated',
    title: 'Authentification requise',
    headers: { 'www-authenticate': challenge },
  });
}

/**
 * Authentifie toutes les routes du contexte Fastify (à enregistrer dans le contexte `/api/v1`, sans
 * fastify-plugin), sauf celles qui déclarent `config.public`. Le tenant vient uniquement du jeton.
 */
export function registerAuthentication(
  app: AnyFastifyInstance,
  opts: { verifier: TokenVerifier },
): void {
  app.decorateRequest('auth', null);
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.config.public === true) return;
    const header = request.headers.authorization;
    const match = header === undefined ? null : BEARER.exec(header);
    const token = match?.[1];
    if (token === undefined) {
      throw unauthenticated(header !== undefined && /^Bearer\b/i.test(header));
    }
    try {
      request.auth = await opts.verifier.verify(token);
    } catch (error) {
      if (error instanceof InvalidTokenError) {
        request.log.debug({ reason: error.reason }, 'jeton refusé');
        throw unauthenticated(true);
      }
      throw error;
    }
  });
}

/** Le jeton vérifié de la requête ; 401 si la route n'a pas été authentifiée. */
export function requireAuth(request: FastifyRequest): AccessTokenClaims {
  if (request.auth === null) throw unauthenticated(false);
  return request.auth;
}
