import fastifySwagger from '@fastify/swagger';
import {
  createTransferGate,
  DEFAULT_DRIVE_LIMITS,
  type DriveLimits,
  type EditorRelay,
  type EditorRelayLimits,
  isEditorSocket,
  PREVIEW_CORS_HEADERS,
  PREVIEW_PATH,
  redactDownloadTicket,
  type WopiLimits,
} from '@newgate/module-drive';
import { redactContentTicket } from '@newgate/module-email';
import { newId } from '@newgate/platform';
import {
  closeUnreadRequests,
  ProblemError,
  registerAuthentication,
  registerProblemHandling,
  registerRateLimit,
  type TokenVerifier,
} from '@newgate/platform/http';
import Fastify, { type FastifyBaseLogger, type FastifyInstance, LogController } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { Logger } from 'pino';
import {
  type CoreModules,
  registerContentRoutes,
  registerModuleRoutes,
  registerOfficeRoutes,
} from './modules.ts';

/** Limites de débit (A1, D-51) ; les tests les abaissent. */
export interface CoreLimits {
  /** Requêtes par IP et par minute, avant l'authentification. */
  perIpPerMinute: number;
  drive?: Partial<DriveLimits>;
  wopi?: Partial<WopiLimits>;
  editorRelay?: Partial<EditorRelayLimits>;
}

export const DEFAULT_CORE_LIMITS: CoreLimits = { perIpPerMinute: 1200 };

/**
 * Application HTTP de core, sans écoute (les tests l'appellent par `inject`). Toute route sous
 * /api/v1 exige un jeton, sauf déclaration `config.public` (D-35).
 */
export async function buildCoreApp(opts: {
  modules: CoreModules;
  verifier: TokenVerifier;
  logger: Logger;
  /** Proxies (CIDR) dont X-Forwarded-For est cru ; vide : l'IP est celle du pair. */
  trustedProxies?: readonly string[];
  limits?: CoreLimits;
}): Promise<FastifyInstance> {
  const limits = opts.limits ?? DEFAULT_CORE_LIMITS;
  const trustedProxies = opts.trustedProxies ?? [];
  const loggerInstance: FastifyBaseLogger = opts.logger;
  const app = Fastify({
    loggerInstance,
    genReqId: () => newId(),
    // L'identifiant de requête n'est jamais repris du client.
    requestIdHeader: false,
    trustProxy: trustedProxies.length === 0 ? false : [...trustedProxies],
    // Un téléversement peut durer des heures : pas de délai global de requête (Node : 5 min par
    // défaut). Les clients trop lents sont coupés par le débit minimal du drive (D-51).
    requestTimeout: 0,
    // Seule la connexion de l'éditeur change de protocole (D-128) ; sans ce tri, un `Upgrade` posé sur une
    // autre demande la laisserait sans réponse.
    http: {
      shouldUpgradeCallback: (request) =>
        opts.modules.office !== undefined && isEditorSocket(request),
    },
    // Journal des requêtes écrit ci-dessous, sans ticket dans l'URL (D-46, D-77).
    logController: new LogController({ disableRequestLogging: true }),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandling(app);
  // Réponse avant la fin du corps (refus) : connexion fermée, le corps n'est pas lu (D-51).
  closeUnreadRequests(app);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    // Les réponses de l'API contiennent des données personnelles : jamais en cache.
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // Posés ici, avant le limiteur par adresse : sans eux, son 429 à `GET /d` (D-94) serait pour la page de
    // visionneuse une erreur réseau, sans statut ni `Retry-After`.
    if (request.url.split('?', 1)[0] === PREVIEW_PATH) reply.headers(PREVIEW_CORS_HEADERS);
  });

  // Par IP, sur toutes les requêtes (avant l'authentification), sauf les sondes de santé.
  await registerRateLimit(app, { perIpPerMinute: limits.perIpPerMinute });

  let relay: EditorRelay | null = null;
  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        // Chemin seul : la chaîne de requête peut porter une recherche de contacts (D-31) ou un
        // jeton d'édition (D-86).
        url: redactContentTicket(redactDownloadTicket(request.url.split('?', 1)[0] ?? '')),
        statusCode: reply.statusCode,
        responseTime: Math.round(reply.elapsedTime),
      },
      'requête traitée',
    );
    // Partage, groupe, déplacement : un droit a pu être retiré, l'éditeur ouvert doit le savoir (D-128).
    if (request.method !== 'GET' && request.url.startsWith('/api/')) relay?.recheck();
  });

  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'NewGate API', version: '0.0.0' },
      components: {
        securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
      security: [{ bearer: [] }],
    },
    transform: jsonSchemaTransform,
  });

  // Places de transfert communes à l'API et à l'éditeur (D-51).
  const { transfersGlobal, transfersPerUser } = { ...DEFAULT_DRIVE_LIMITS, ...limits.drive };
  const transfers = createTransferGate({ global: transfersGlobal, perUser: transfersPerUser });

  await app.register(
    (api, _opts, done) => {
      registerAuthentication(api, { verifier: opts.verifier });
      registerModuleRoutes(api, opts.modules, transfers, limits.drive);
      api.get('/openapi.json', { config: { public: true }, schema: { hide: true } }, () =>
        app.swagger(),
      );
      done();
    },
    { prefix: '/api/v1' },
  );

  registerContentRoutes(app, opts.modules, transfers, limits.drive);
  relay = registerOfficeRoutes(app, opts.modules, transfers, limits.wopi, limits.editorRelay);

  const probe = { config: { rateLimit: false }, schema: { hide: true } } as const;
  app.get('/health/live', probe, () => ({ status: 'ok' }));
  app.get('/health/ready', probe, async () => {
    try {
      await Promise.all([
        ...opts.modules.databases.map((db) => db.ping()),
        ...opts.modules.probes.map((probe) => probe()),
      ]);
    } catch {
      throw new ProblemError({ status: 503, slug: 'not-ready', title: 'Service indisponible' });
    }
    return { status: 'ok' };
  });

  app.addHook('onClose', async () => {
    await opts.modules.email?.close();
  });

  await app.ready();
  return app;
}
