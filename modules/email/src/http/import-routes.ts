// Routes d'import d'anciennes boîtes (D-106). Un lot est binaire : en-tête JSON précédé de sa longueur, puis les
// messages bout à bout (domain/import.ts). Rien d'un message ni d'un dossier ne passe par une URL.
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import type { AnyFastifyInstance } from '@newgate/platform/http';
import { ProblemError, userRateLimit } from '@newgate/platform/http';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ImportsApi } from '../application/imports.ts';
import { IMPORT_OUTCOMES, IMPORT_STATES, MAX_BATCH_MESSAGES } from '../domain/import.ts';
import type { EmailRunner } from './context.ts';

/** Lots par utilisateur et par minute ; le volume par heure a sa propre borne. */
export const IMPORT_BATCHES_PER_MINUTE = 240;

const view = z.object({
  id: z.uuid(),
  state: z.enum(IMPORT_STATES),
  createdAt: z.string(),
  finishedAt: z.string().nullable(),
  imported: z.number().int(),
  existing: z.number().int(),
  refused: z.number().int(),
  kept: z.number().int(),
});
const params = z.object({ id: z.uuid() });

export function registerImportRoutes(
  app: AnyFastifyInstance,
  deps: { imports: ImportsApi; run: EmailRunner },
): void {
  const { imports, run } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['email'];
  const writes = userRateLimit(app, { name: 'email-imports', perMinute: 120 });
  const batches = userRateLimit(app, {
    name: 'email-import-batches',
    perMinute: IMPORT_BATCHES_PER_MINUTE,
  });

  api.get(
    '/email/imports',
    {
      schema: {
        tags,
        operationId: 'listEmailImports',
        summary: 'Imports de l’utilisateur, le plus récent d’abord (20 au plus)',
        response: { 200: z.object({ items: z.array(view) }) },
      },
    },
    async (request) => ({ items: await run(request, (ctx) => imports.listImports(ctx)) }),
  );

  api.get(
    '/email/imports/:id',
    {
      schema: {
        tags,
        operationId: 'getEmailImport',
        summary: 'Avancement d’un import',
        params,
        response: { 200: view },
      },
    },
    async (request) => run(request, (ctx) => imports.getImport(ctx, request.params.id)),
  );

  api.post(
    '/email/imports',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'startEmailImport',
        summary: 'Ouvrir un import ; un seul à la fois par utilisateur',
        response: { 201: view },
      },
    },
    async (request, reply) =>
      reply.status(201).send(await run(request, (ctx) => imports.startImport(ctx))),
  );

  api.post(
    '/email/imports/:id/known',
    {
      preHandler: batches,
      schema: {
        tags,
        operationId: 'knownImportMessages',
        summary: 'Parmi ces empreintes (SHA-256), celles que cet import a déjà traitées',
        params,
        body: z
          .object({
            fingerprints: z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(5 * MAX_BATCH_MESSAGES),
          })
          .strict(),
        response: { 200: z.object({ known: z.array(z.string()) }) },
      },
    },
    async (request) => ({
      known: await run(request, (ctx) =>
        imports.knownMessages(ctx, request.params.id, request.body.fingerprints),
      ),
    }),
  );

  api.post(
    '/email/imports/:id/finish',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'finishEmailImport',
        summary: 'Terminer un import',
        params,
        response: { 200: view },
      },
    },
    async (request) => run(request, (ctx) => imports.finishImport(ctx, request.params.id)),
  );

  api.post(
    '/email/imports/:id/cancel',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'cancelEmailImport',
        summary:
          'Retirer ce que l’import a ajouté et qui n’a pas été déplacé ; à rappeler tant que l’état est cancelling',
        params,
        response: { 200: view },
      },
    },
    async (request) => run(request, (ctx) => imports.cancelImport(ctx, request.params.id)),
  );

  app.register((scope, _opts, done) => {
    // Flux : Fastify n'y borne rien. Le lecteur ne lit que les tailles annoncées, elles-mêmes bornées, et
    // refuse le premier octet en trop.
    scope.addContentTypeParser('application/octet-stream', (_request, payload, next) => {
      next(null, payload);
    });
    scope.withTypeProvider<ZodTypeProvider>().post(
      '/email/imports/:id/messages',
      {
        preHandler: batches,
        schema: {
          tags,
          operationId: 'importMessages',
          summary:
            'Importer un lot : longueur de l’en-tête (4 octets, gros-boutiste), en-tête JSON, puis les messages bruts bout à bout. Le renvoyer ne crée aucun doublon',
          params,
          response: { 200: z.object({ outcomes: z.array(z.enum(IMPORT_OUTCOMES)) }) },
        },
      },
      async (request) => {
        const body = request.body;
        if (!(body instanceof Readable)) {
          throw new ProblemError({
            status: 415,
            slug: 'unsupported-media-type',
            title: 'Type de contenu non pris en charge',
          });
        }
        return {
          outcomes: await run(request, (ctx) =>
            imports.importBatch(
              ctx,
              request.params.id,
              Readable.toWeb(body) as ReadableStream<Uint8Array>,
            ),
          ),
        };
      },
    );
    done();
  });
}
