// Limitation de débit (A1, D-51), en mémoire : une seule instance de core en v1 (Valkey ensuite).
// - par IP (IPv6 regroupée par /64), sur toutes les requêtes, avant l'authentification ; l'IP vient
//   de X-Forwarded-For seulement si le pair est un proxy de confiance (`trustProxy`, fixé par core) ;
// - par utilisateur, sur les routes coûteuses, après l'authentification (clé : tenant et sujet du
//   jeton vérifié, jamais une valeur fournie par le client).
// Au-delà : 429, `Retry-After` en secondes et problème RFC 9457 `/problems/rate-limited`.
import fastifyRateLimit from '@fastify/rate-limit';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { clientAddressKey } from '../net.ts';
import { type AnyFastifyInstance, ProblemError } from './problem.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Compteurs gardés en mémoire par limiteur : assez pour qu'une rotation d'adresses n'en évince pas. */
const CACHE_ENTRIES = 100_000;

/** Aucun en-tête `X-RateLimit-*` : seul `Retry-After` est envoyé, sur la réponse 429. */
const NO_HEADERS = {
  'x-ratelimit-limit': false,
  'x-ratelimit-remaining': false,
  'x-ratelimit-reset': false,
} as const;

function rateLimited(retryAfterSeconds: number): ProblemError {
  return new ProblemError({
    status: 429,
    slug: 'rate-limited',
    title: 'Trop de requêtes',
    headers: { 'retry-after': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  });
}

/**
 * Limite par IP sur toutes les requêtes, routes inconnues comprises, sauf les routes qui déclarent
 * `config: { rateLimit: false }` (sondes de santé). Hook `onRequest` de la racine : il passe avant
 * ceux des contextes enfants, donc avant l'authentification. À enregistrer avant les routes.
 */
export async function registerRateLimit(
  app: AnyFastifyInstance,
  opts: { perIpPerMinute: number },
): Promise<void> {
  await app.register(fastifyRateLimit, {
    global: false,
    max: opts.perIpPerMinute,
    timeWindow: MINUTE,
    cache: CACHE_ENTRIES,
    keyGenerator: (request) => `ip:${clientAddressKey(request.ip)}`,
    addHeadersOnExceeding: NO_HEADERS,
    addHeaders: { ...NO_HEADERS, 'retry-after': false },
    errorResponseBuilder: (_request, context) => rateLimited(context.ttl / 1000),
  });
  const perIp = app.createRateLimit();
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.config.rateLimit === false) return;
    const result = await perIp(request);
    if (!result.isAllowed && result.isExceeded) throw rateLimited(result.ttlInSeconds);
  });
}

function userKey(request: FastifyRequest): string {
  const auth = request.auth;
  // Une route limitée par utilisateur exige un jeton : sans lui, l'authentification a déjà répondu 401.
  if (auth === null) throw new Error('limitation par utilisateur sur une route sans jeton');
  return `${auth.tenantId}:${auth.subject}`;
}

/**
 * Limite par clé, à appeler quand l'appelant est reconnu : la clé vient d'une donnée vérifiée, sinon
 * n'importe qui remplirait la mémoire ou prendrait la part d'un autre. `name` sépare les compteurs.
 * Requiert `registerRateLimit`.
 */
export function keyedRateLimit(
  app: AnyFastifyInstance,
  opts: { name: string } & ({ perMinute: number } | { perHour: number }),
): (request: FastifyRequest, key: string) => Promise<void> {
  const keys = new WeakMap<FastifyRequest, string>();
  const check = app.createRateLimit({
    max: 'perHour' in opts ? opts.perHour : opts.perMinute,
    timeWindow: 'perHour' in opts ? HOUR : MINUTE,
    keyGenerator: (request) => `${opts.name}:${keys.get(request) ?? ''}`,
  });
  return async (request, key) => {
    keys.set(request, key);
    const result = await check(request);
    if (!result.isAllowed && result.isExceeded) throw rateLimited(result.ttlInSeconds);
  };
}

/**
 * Limite par utilisateur, à placer en `preHandler` d'une route authentifiée. `name` sépare les
 * compteurs de deux routes limitées pour le même utilisateur. Requiert `registerRateLimit`.
 */
export function userRateLimit(
  app: AnyFastifyInstance,
  opts: { name: string } & ({ perMinute: number } | { perHour: number }),
): preHandlerAsyncHookHandler {
  const hourly = 'perHour' in opts;
  const check = app.createRateLimit({
    max: hourly ? opts.perHour : opts.perMinute,
    timeWindow: hourly ? HOUR : MINUTE,
    // Magasin propre à ce limiteur, de CACHE_ENTRIES compteurs (options de registerRateLimit).
    keyGenerator: (request) => `user:${opts.name}:${userKey(request)}`,
  });
  return async (request) => {
    const result = await check(request);
    if (!result.isAllowed && result.isExceeded) throw rateLimited(result.ttlInSeconds);
  };
}
