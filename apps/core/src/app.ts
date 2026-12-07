import fastifySwagger from '@fastify/swagger';
import { newId } from '@newgate/platform';
import {
  ProblemError,
  registerAuthentication,
  registerProblemHandling,
  type TokenVerifier,
} from '@newgate/platform/http';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { Logger } from 'pino';
import { type CoreModules, registerModuleRoutes } from './modules.ts';

/**
 * Application HTTP de core, sans écoute (les tests l'appellent par `inject`). Toute route sous
 * /api/v1 exige un jeton, sauf déclaration `config.public` (D-35).
 */
export async function buildCoreApp(opts: {
  modules: CoreModules;
  verifier: TokenVerifier;
  logger: Logger;
}): Promise<FastifyInstance> {
  const loggerInstance: FastifyBaseLogger = opts.logger;
  const app = Fastify({
    loggerInstance,
    genReqId: () => newId(),
    // L'identifiant de requête n'est jamais repris du client.
    requestIdHeader: false,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerProblemHandling(app);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    // Les réponses de l'API contiennent des données personnelles : jamais en cache.
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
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

  await app.register(
    (api, _opts, done) => {
      registerAuthentication(api, { verifier: opts.verifier });
      registerModuleRoutes(api, opts.modules);
      api.get('/openapi.json', { config: { public: true }, schema: { hide: true } }, () =>
        app.swagger(),
      );
      done();
    },
    { prefix: '/api/v1' },
  );

  app.get('/health/live', { schema: { hide: true } }, () => ({ status: 'ok' }));
  app.get('/health/ready', { schema: { hide: true } }, async () => {
    try {
      await Promise.all(opts.modules.databases.map((db) => db.ping()));
    } catch {
      throw new ProblemError({ status: 503, slug: 'not-ready', title: 'Service indisponible' });
    }
    return { status: 'ok' };
  });

  await app.ready();
  return app;
}
