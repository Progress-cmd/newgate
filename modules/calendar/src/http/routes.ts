// Routes HTTP de l'agenda, montées sous /api/v1 par apps/core (D-60, D-65). Le compte vient du
// jeton ; un identifiant d'un autre compte donne 404, comme un identifiant inconnu.
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import {
  AccountConflictError,
  AccountDisabledError,
  BlobTooLargeError,
  DuplicateCalendarError,
  type MailContext,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '@newgate/module-mail';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import {
  type AnyFastifyInstance,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z, ZodError } from 'zod';
import {
  type CalendarApi,
  InvalidWindowError,
  TooManyCalendarsError,
} from '../application/calendar.ts';
import {
  IMPORT_MAX_BYTES,
  ImportTooLargeError,
  MalformedImportError,
} from '../application/import.ts';
import {
  EndBeforeStartError,
  eventChanges,
  eventInput,
  FREQUENCIES,
  ReadOnlyRecurrenceError,
} from '../domain/event.ts';
import { InvalidTimeZoneError, NonexistentLocalTimeError } from '../domain/time.ts';

/** Écritures par utilisateur et par minute (D-51, contraintes globales du plan 2.1). */
export const CALENDAR_WRITES_PER_MINUTE = 300;
/** Imports par utilisateur et par heure (D-64). */
export const CALENDAR_IMPORTS_PER_HOUR = 10;

function toProblem(error: unknown): unknown {
  const problem = (status: number, slug: string, title: string) =>
    new ProblemError({ status, slug, title });
  if (error instanceof NotFoundError) return problem(404, 'not-found', 'Ressource introuvable');
  if (error instanceof ReadOnlyRecurrenceError) {
    return problem(409, 'read-only-recurrence', 'Dates de la série en lecture seule');
  }
  if (error instanceof DuplicateCalendarError) {
    return problem(409, 'duplicate-calendar', 'Agenda déjà présent');
  }
  if (error instanceof TooManyCalendarsError) {
    return problem(409, 'too-many-calendars', 'Trop d’agendas');
  }
  if (error instanceof NonexistentLocalTimeError) {
    return problem(422, 'nonexistent-local-time', 'Heure inexistante dans ce fuseau');
  }
  if (error instanceof EndBeforeStartError) {
    return problem(422, 'end-before-start', 'La fin doit suivre le début');
  }
  if (error instanceof InvalidTimeZoneError) {
    return problem(422, 'invalid-time-zone', 'Fuseau horaire inconnu');
  }
  if (error instanceof ImportTooLargeError || error instanceof BlobTooLargeError) {
    return problem(
      413,
      'import-too-large',
      'Fichier trop volumineux (10 Mio et 5 000 éléments au plus)',
    );
  }
  if (error instanceof MalformedImportError) {
    return problem(422, 'malformed-file', 'Fichier illisible');
  }
  if (error instanceof InvalidWindowError) {
    return problem(400, 'invalid-window', 'Période invalide (62 jours au plus)');
  }
  if (error instanceof AccountDisabledError || error instanceof AccountConflictError) {
    return problem(403, 'account-disabled', 'Agenda et contacts désactivés pour ce compte');
  }
  if (error instanceof StalwartResponseTooLargeError) {
    return problem(
      413,
      'import-too-large',
      'Fichier trop volumineux (10 Mio et 5 000 éléments au plus)',
    );
  }
  if (error instanceof StalwartUnavailableError) {
    return new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément indisponible',
      headers: { 'retry-after': '5' },
    });
  }
  if (error instanceof ZodError || error instanceof RangeError) {
    return problem(400, 'bad-request', 'Requête invalide');
  }
  return error;
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const calendarView = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string().nullable(),
  isDefault: z.boolean(),
});
const occurrence = z.object({
  eventId: z.string(),
  occurrenceId: z.string(),
  calendarId: z.string(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  timeZone: z.string().nullable(),
  recurring: z.boolean(),
});
const eventView = z.object({
  id: z.string(),
  calendarId: z.string(),
  uid: z.string(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  timeZone: z.string().nullable(),
  location: z.string().nullable(),
  description: z.string().nullable(),
  recurring: z.boolean(),
  recurrence: z.object({ frequency: z.enum(FREQUENCIES), until: z.string().nullable() }).nullable(),
  fixedDates: z.boolean(),
});
const calendarInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      // Stalwart compte 250 octets au plus : 80 caractères en font 240 dans toutes les écritures.
      .max(80)
      // Ni contrôle, ni demi-caractère : XML ne sait pas les écrire (création en CalDAV).
      .regex(/^[^\p{Cc}\p{Cs}\uFFFE\uFFFF]*$/u),
    color: z
      .string()
      .regex(/^#[0-9a-f]{6}$/i)
      .nullable(),
  })
  .strict();
const importResult = z.object({
  created: z.number().int(),
  skipped: z.number().int(),
  failed: z.array(z.object({ uid: z.string().optional(), reason: z.string() })),
});
const occurrencesQuery = z
  .object({
    from: z.string().max(19),
    to: z.string().max(19),
    timeZone: z.string().max(64),
    calendarId: z.union([id, z.array(id).max(50)]).optional(),
  })
  .strict();

export function registerCalendarRoutes(
  app: AnyFastifyInstance,
  deps: {
    calendar: CalendarApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant'>;
  },
): void {
  const { calendar } = deps;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['calendar'];
  const writes = userRateLimit(app, {
    name: 'calendar-writes',
    perMinute: CALENDAR_WRITES_PER_MINUTE,
  });

  async function who(request: FastifyRequest): Promise<MailContext> {
    const tenantId = parseTenantId(requireAuth(request).tenantId);
    const { user } = await resolveAccount(request, deps);
    return { tenantId, userId: user.userId };
  }

  async function run<R>(fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      throw toProblem(error);
    }
  }

  api.get(
    '/calendar/calendars',
    {
      schema: {
        tags,
        operationId: 'listCalendars',
        summary: 'Agendas de l’utilisateur',
        response: { 200: z.object({ items: z.array(calendarView) }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return { items: await run(() => calendar.listCalendars(ctx)) };
    },
  );

  api.post(
    '/calendar/calendars',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'createCalendar',
        summary: 'Créer un agenda',
        body: calendarInput,
        response: { 201: calendarView },
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      return reply.status(201).send(await run(() => calendar.createCalendar(ctx, request.body)));
    },
  );

  api.patch(
    '/calendar/calendars/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'updateCalendar',
        summary: 'Changer le nom ou la couleur d’un agenda',
        params: z.object({ id }),
        body: calendarInput.partial(),
        response: { 200: calendarView },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { name, color } = request.body;
      return run(() =>
        calendar.updateCalendar(ctx, request.params.id, {
          ...(name === undefined ? {} : { name }),
          ...(color === undefined ? {} : { color }),
        }),
      );
    },
  );

  api.get(
    '/calendar/occurrences',
    {
      schema: {
        tags,
        operationId: 'listOccurrences',
        summary: 'Occurrences d’une période (62 jours au plus), dans le fuseau demandé',
        querystring: occurrencesQuery,
        response: {
          200: z.object({ items: z.array(occurrence), truncated: z.boolean() }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      const { from, to, timeZone, calendarId } = request.query;
      return run(() =>
        calendar.listOccurrences(ctx, {
          from,
          to,
          timeZone,
          ...(calendarId === undefined
            ? {}
            : { calendarIds: typeof calendarId === 'string' ? [calendarId] : calendarId }),
        }),
      );
    },
  );

  api.get(
    '/calendar/events/:id',
    {
      schema: {
        tags,
        operationId: 'getEvent',
        summary: 'Événement, dans son propre fuseau',
        params: z.object({ id }),
        response: { 200: eventView },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => calendar.getEvent(ctx, request.params.id));
    },
  );

  api.post(
    '/calendar/events',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'createEvent',
        summary: 'Créer un événement (l’uid rend la création rejouable)',
        body: eventInput,
        response: { 200: eventView, 201: eventView },
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      const { event, created } = await run(() => calendar.createEvent(ctx, request.body));
      return reply.status(created ? 201 : 200).send(event);
    },
  );

  api.patch(
    '/calendar/events/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'updateEvent',
        summary: 'Modifier un événement (seules les propriétés changées sont écrites)',
        params: z.object({ id }),
        body: eventChanges,
        response: { 200: eventView },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => calendar.updateEvent(ctx, request.params.id, request.body));
    },
  );

  api.delete(
    '/calendar/events/:id',
    {
      preHandler: writes,
      schema: {
        tags,
        operationId: 'deleteEvent',
        summary: 'Supprimer un événement',
        params: z.object({ id }),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => calendar.deleteEvent(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  // Seule route de l'agenda à corps iCalendar : l'analyseur n'existe que dans ce contexte (415 ailleurs).
  app.register((scope, _opts, done) => {
    scope.addContentTypeParser(
      'text/calendar',
      { parseAs: 'buffer', bodyLimit: IMPORT_MAX_BYTES },
      (_request, body, next) => {
        next(null, body);
      },
    );
    scope.withTypeProvider<ZodTypeProvider>().post(
      '/calendar/imports',
      {
        preHandler: userRateLimit(app, {
          name: 'calendar-imports',
          perHour: CALENDAR_IMPORTS_PER_HOUR,
        }),
        bodyLimit: IMPORT_MAX_BYTES,
        schema: {
          tags,
          operationId: 'importCalendar',
          summary: 'Importer un fichier .ics (text/calendar) sans doublon ni invitation',
          querystring: z.object({ calendarId: id.optional() }).strict(),
          response: { 200: importResult },
        },
      },
      async (request) => {
        const ctx = await who(request);
        if (!Buffer.isBuffer(request.body)) {
          throw new ProblemError({
            status: 415,
            slug: 'unsupported-media-type',
            title: 'Type de contenu non pris en charge',
          });
        }
        const body = new Uint8Array(request.body);
        return run(() => calendar.importIcs(ctx, body, request.query.calendarId));
      },
    );
    done();
  });
}
