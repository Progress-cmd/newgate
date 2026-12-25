// Routes HTTP des mots de passe d'application (D-62, D-68), montées sous /api/v1 par apps/core.
// Le secret n'est rendu qu'à la création, jamais mis en cache ni journalisé (T14).
import { createHash } from 'node:crypto';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
import type { TenancyApi } from '@newgate/module-tenancy';
import { parseTenantId } from '@newgate/platform';
import {
  type AnyFastifyInstance,
  keyedRateLimit,
  ProblemError,
  requireAuth,
  userRateLimit,
} from '@newgate/platform/http';
import type { FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z, ZodError } from 'zod';
import {
  APP_PASSWORD_PROFILES,
  appPasswordLabel,
  jmapId,
  type MailApi,
  type MailContext,
} from '../application/mail.ts';
import { absenceRequest, absenceSchema } from '../domain/absence.ts';
import {
  AbsenceOverError,
  AccountConflictError,
  AccountDisabledError,
  MailboxFullError,
  AddressesClosedError,
  AddressLimitError,
  AddressUnavailableError,
  LastAddressError,
  AddressRedirectedError,
  RedirectCodeError,
  RedirectDestinationError,
  AppPasswordLimitError,
  MailNotAvailableError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';

/** Limites des mots de passe d'application (D-62). */
export interface MailLimits {
  /** Créations par utilisateur et par heure. */
  appPasswordsPerHour: number;
  /** Créations d'adresse par utilisateur et par heure (D-105), refus compris. */
  addressesPerHour: number;
  /** Demandes de redirection par utilisateur et par heure : chacune peut envoyer un code. */
  redirectsPerHour: number;
  /** Codes envoyés par heure à une même destination, par tenant. */
  codesPerDestinationPerHour: number;
  /** Absences écrites par utilisateur et par heure : changée, elle répond de nouveau à tous (fait 52). */
  absencesPerHour: number;
  /** Âge maximal de la connexion (`auth_time`) pour créer un mot de passe, en secondes (T11). */
  reauthenticationSeconds: number;
}

export const DEFAULT_MAIL_LIMITS: MailLimits = {
  appPasswordsPerHour: 10,
  addressesPerHour: 20,
  redirectsPerHour: 10,
  codesPerDestinationPerHour: 5,
  absencesPerHour: 20,
  reauthenticationSeconds: 600,
};

function toProblem(error: unknown): unknown {
  const problem = (status: number, slug: string, title: string) =>
    new ProblemError({ status, slug, title });
  if (error instanceof NotFoundError) return problem(404, 'not-found', 'Ressource introuvable');
  if (error instanceof MailboxFullError) return problem(507, 'mailbox-full', 'Boîte pleine');
  if (error instanceof AccountDisabledError || error instanceof AccountConflictError) {
    return problem(403, 'account-disabled', 'Agenda et contacts désactivés pour ce compte');
  }
  if (error instanceof StalwartUnavailableError || error instanceof StalwartResponseTooLargeError) {
    return new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément indisponible',
      headers: { 'retry-after': '5' },
    });
  }
  if (error instanceof AppPasswordLimitError) {
    return problem(409, 'app-password-limit', 'Nombre maximal de mots de passe atteint');
  }
  if (error instanceof MailNotAvailableError) {
    return problem(409, 'mail-not-available', 'Aucune adresse mail pour ce compte');
  }
  if (error instanceof AddressesClosedError) {
    return problem(403, 'addresses-closed', 'Création d’adresses fermée');
  }
  if (error instanceof AddressUnavailableError) {
    return problem(409, 'address-unavailable', 'Adresse indisponible');
  }
  if (error instanceof AddressLimitError) {
    return problem(409, 'address-limit', 'Nombre maximal d’adresses atteint');
  }
  if (error instanceof LastAddressError) {
    return problem(409, 'last-address', 'Dernière adresse du compte');
  }
  if (error instanceof AddressRedirectedError) {
    return problem(409, 'address-redirected', 'Adresse redirigée');
  }
  if (error instanceof RedirectCodeError) {
    return problem(409, 'redirect-code', 'Code refusé');
  }
  if (error instanceof RedirectDestinationError) {
    return problem(400, 'redirect-destination', 'Destination refusée');
  }
  if (error instanceof AbsenceOverError) {
    return problem(400, 'absence-over', 'Absence déjà terminée');
  }
  if (error instanceof ZodError) return problem(400, 'bad-request', 'Requête invalide');
  return error;
}

const profile = z.enum(APP_PASSWORD_PROFILES);
const appPassword = z.object({
  id: z.string(),
  label: z.string(),
  profile,
  createdAt: z.string(),
});
const mailSettings = z.object({
  imap: z.object({ host: z.string(), port: z.literal(993) }),
  smtp: z.object({ host: z.string(), port: z.literal(465) }),
  username: z.string(),
});
const mailRedirect = z.object({
  id: z.uuid(),
  destination: z.string(),
  keepCopy: z.boolean(),
  state: z.enum(['pending', 'active']),
});
const mailAddress = z.object({
  id: z.uuid().nullable(),
  address: z.string(),
  state: z.enum(['pending', 'active', 'retired']),
});
const davSettings = z.object({ server: z.string(), username: z.string() });

export function registerMailRoutes(
  app: AnyFastifyInstance,
  deps: {
    mail: MailApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant' | 'getEntitlements'>;
    limits?: Partial<MailLimits>;
  },
): void {
  const { mail } = deps;
  const limits = { ...DEFAULT_MAIL_LIMITS, ...deps.limits };
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['app-passwords'];
  const addressTags = ['mail-addresses'];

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

  /** Connexion récente exigée (T11) : un jeton volé et ancien ne crée pas d'accès durable. */
  function recentSignIn(request: FastifyRequest): Promise<void> {
    const { authTime } = requireAuth(request);
    const now = Math.floor(Date.now() / 1000);
    if (authTime === null || now - authTime > limits.reauthenticationSeconds) {
      return Promise.reject(
        new ProblemError({
          status: 401,
          slug: 'reauthentication-required',
          title: 'Reconnexion nécessaire',
        }),
      );
    }
    return Promise.resolve();
  }

  api.get(
    '/app-passwords',
    {
      schema: {
        tags,
        operationId: 'listAppPasswords',
        summary: 'Mots de passe d’application, sans leur secret',
        response: { 200: z.object({ items: z.array(appPassword) }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return { items: await run(() => mail.listAppPasswords(ctx)) };
    },
  );

  api.post(
    '/app-passwords',
    {
      preHandler: [
        recentSignIn,
        userRateLimit(app, { name: 'app-passwords-create', perHour: limits.appPasswordsPerHour }),
      ],
      schema: {
        tags,
        operationId: 'createAppPassword',
        summary:
          'Créer un mot de passe d’application restreint à un profil : agenda et contacts, ou mail (secret montré une fois)',
        body: z.object({ label: appPasswordLabel, profile: profile.default('dav') }).strict(),
        response: {
          201: z.object({
            id: z.string(),
            secret: z.string(),
            username: z.string(),
            server: z.string(),
          }),
        },
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      const created = await run(() =>
        mail.createAppPassword(ctx, request.body.label, request.body.profile),
      );
      return reply.status(201).header('cache-control', 'no-store').send(created);
    },
  );

  api.delete(
    '/app-passwords',
    {
      schema: {
        tags,
        operationId: 'revokeAllAppPasswords',
        summary: 'Révoquer tous ses mots de passe d’application',
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => mail.revokeAllAppPasswords(ctx));
      return reply.status(204).send();
    },
  );

  api.delete(
    '/app-passwords/:id',
    {
      schema: {
        tags,
        operationId: 'revokeAppPassword',
        summary: 'Révoquer un mot de passe d’application',
        params: z.object({ id: jmapId }),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => mail.revokeAppPassword(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  api.get(
    '/app-passwords/dav-settings',
    {
      schema: {
        tags,
        operationId: 'getDavSettings',
        summary: 'Adresse du serveur DAV et identifiant à saisir dans le client',
        response: { 200: davSettings },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.getDavSettings(ctx));
    },
  );

  api.get(
    '/app-passwords/mail-settings',
    {
      schema: {
        tags,
        operationId: 'getMailSettings',
        summary: 'Réglages IMAP et SMTP à saisir dans le client, ou null sans adresse mail',
        response: { 200: z.object({ settings: mailSettings.nullable() }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return { settings: await run(() => mail.getMailSettings(ctx)) };
    },
  );

  api.get(
    '/mail/addresses',
    {
      schema: {
        tags: addressTags,
        operationId: 'listMailAddresses',
        summary: 'Adresses de l’utilisateur ; `id` nul pour celles que le serveur attribue',
        response: {
          200: z.object({
            items: z.array(mailAddress.extend({ redirect: mailRedirect.nullable() })),
            domains: z.array(z.string()),
          }),
        },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.listAddresses(ctx));
    },
  );

  api.post(
    '/mail/addresses',
    {
      preHandler: [
        userRateLimit(app, { name: 'mail-addresses-create', perHour: limits.addressesPerHour }),
      ],
      schema: {
        tags: addressTags,
        operationId: 'createMailAddress',
        summary: 'Créer une adresse, ou reprendre une adresse retirée',
        body: z.object({ address: z.string().max(320) }).strict(),
        response: { 201: mailAddress },
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      const { mailMaxAddresses } = await deps.tenancy.getEntitlements(parseTenantId(ctx.tenantId));
      const created = await run(() =>
        mail.createAddress(ctx, request.body.address, mailMaxAddresses),
      );
      return reply.status(201).send(created);
    },
  );

  api.delete(
    '/mail/addresses/:id',
    {
      schema: {
        tags: addressTags,
        operationId: 'retireMailAddress',
        summary: 'Retirer une adresse : elle ne reçoit plus, et reste réservée à l’utilisateur',
        params: z.object({ id: z.uuid() }),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => mail.retireAddress(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  const perDestination = keyedRateLimit(app, {
    name: 'mail-redirect-destination',
    perHour: limits.codesPerDestinationPerHour,
  });

  // L'adresse et la destination sont dans le corps : le chemin d'une requête va au journal.
  api.put(
    '/mail/redirects',
    {
      preHandler: [
        recentSignIn,
        userRateLimit(app, { name: 'mail-redirects', perHour: limits.redirectsPerHour }),
      ],
      schema: {
        tags: addressTags,
        operationId: 'requestMailRedirect',
        summary: 'Faire suivre une adresse ; un code part vers la destination, qui doit confirmer',
        body: z
          .object({
            address: z.string().max(320),
            destination: z.string().max(320),
            keepCopy: z.boolean().default(true),
          })
          .strict(),
        response: { 200: mailRedirect },
      },
    },
    async (request) => {
      const ctx = await who(request);
      // Compté quand un code part, et par tenant : personne ne prend la part d'un autre.
      const allowCode = (destination: string) => {
        const box = destination.replace(/\+[^@]*@/, '@');
        const key = createHash('sha256').update(`${ctx.tenantId}:${box}`).digest('base64');
        return perDestination(request, key);
      };
      return run(() => mail.requestRedirect(ctx, request.body, allowCode));
    },
  );

  api.post(
    '/mail/redirects/:id/confirm',
    {
      schema: {
        tags: addressTags,
        operationId: 'confirmMailRedirect',
        summary: 'Confirmer une redirection avec le code reçu par la destination',
        params: z.object({ id: z.uuid() }),
        body: z.object({ code: z.string().regex(/^\d{8}$/) }).strict(),
        response: { 200: mailRedirect },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.confirmRedirect(ctx, request.params.id, request.body.code));
    },
  );

  api.delete(
    '/mail/redirects/:id',
    {
      schema: {
        tags: addressTags,
        operationId: 'stopMailRedirect',
        summary: 'Arrêter une redirection, ou annuler une demande en attente',
        params: z.object({ id: z.uuid() }),
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => mail.stopRedirect(ctx, request.params.id));
      return reply.status(204).send();
    },
  );

  api.get(
    '/mail/space',
    {
      schema: {
        tags: ['mail-space'],
        operationId: 'getMailSpace',
        summary:
          'Place prise par les messages, agendas et contacts de l’utilisateur, et sa limite, en octets',
        response: { 200: z.object({ usedBytes: z.number().int(), limitBytes: z.number().int() }) },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.getSpace(ctx));
    },
  );

  const absenceTags = ['mail-absence'];

  api.get(
    '/mail/absence',
    {
      schema: {
        tags: absenceTags,
        operationId: 'getMailAbsence',
        summary: 'Réponse d’absence, en jours du fuseau où ils ont été choisis',
        response: { 200: absenceSchema },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.getAbsence(ctx));
    },
  );

  api.put(
    '/mail/absence',
    {
      preHandler: [userRateLimit(app, { name: 'mail-absence', perHour: limits.absencesPerHour })],
      schema: {
        tags: absenceTags,
        operationId: 'setMailAbsence',
        summary: 'Activer la réponse d’absence ; premier et dernier jours compris',
        body: absenceRequest,
        response: { 200: absenceSchema },
      },
    },
    async (request) => {
      const ctx = await who(request);
      return run(() => mail.setAbsence(ctx, request.body));
    },
  );

  api.delete(
    '/mail/absence',
    {
      schema: {
        tags: absenceTags,
        operationId: 'stopMailAbsence',
        summary: 'Arrêter la réponse d’absence ; son texte est gardé',
      },
    },
    async (request, reply) => {
      const ctx = await who(request);
      await run(() => mail.stopAbsence(ctx));
      return reply.status(204).send();
    },
  );
}
