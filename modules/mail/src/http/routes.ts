// Routes HTTP des mots de passe d'application (D-62, D-68), montées sous /api/v1 par apps/core.
// Le secret n'est rendu qu'à la création, jamais mis en cache ni journalisé (T14).
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route (tags, summary…)
import { type IdentityApi, resolveAccount } from '@newgate/module-identity';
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
  APP_PASSWORD_PROFILES,
  appPasswordLabel,
  jmapId,
  type MailApi,
  type MailContext,
} from '../application/mail.ts';
import {
  AccountConflictError,
  AccountDisabledError,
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
  /** Âge maximal de la connexion (`auth_time`) pour créer un mot de passe, en secondes (T11). */
  reauthenticationSeconds: number;
}

export const DEFAULT_MAIL_LIMITS: MailLimits = {
  appPasswordsPerHour: 10,
  reauthenticationSeconds: 600,
};

function toProblem(error: unknown): unknown {
  const problem = (status: number, slug: string, title: string) =>
    new ProblemError({ status, slug, title });
  if (error instanceof NotFoundError) return problem(404, 'not-found', 'Ressource introuvable');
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
const davSettings = z.object({ server: z.string(), username: z.string() });

export function registerMailRoutes(
  app: AnyFastifyInstance,
  deps: {
    mail: MailApi;
    identity: Pick<IdentityApi, 'ensureUser'>;
    tenancy: Pick<TenancyApi, 'getTenant'>;
    limits?: Partial<MailLimits>;
  },
): void {
  const { mail } = deps;
  const limits = { ...DEFAULT_MAIL_LIMITS, ...deps.limits };
  const api = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['app-passwords'];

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
}
