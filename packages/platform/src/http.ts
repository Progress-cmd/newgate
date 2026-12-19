// Point d'entrée @newgate/platform/http : socle HTTP commun à core et aux routes des modules.
export {
  type AccessTokenClaims,
  createTokenVerifier,
  discoverTokenKeys,
  InvalidTokenError,
  type TokenVerifier,
} from './http/token.ts';
export { registerAuthentication, requireAuth } from './http/authentication.ts';
export { type AnyFastifyInstance, ProblemError, registerProblemHandling } from './http/problem.ts';
export { keyedRateLimit, registerRateLimit, userRateLimit } from './http/rate-limit.ts';
export { closeUnreadRequests } from './http/connection.ts';
export { contentDisposition } from './http/content-disposition.ts';
