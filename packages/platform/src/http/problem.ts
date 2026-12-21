import type {
  FastifyBaseLogger,
  FastifyError,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  FastifyTypeProvider,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
} from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

/** Toute instance Fastify, quels que soient son journal et son fournisseur de types (Zod). */
export type AnyFastifyInstance = FastifyInstance<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  FastifyBaseLogger,
  FastifyTypeProvider
>;

/**
 * Erreur à renvoyer telle quelle au client, au format RFC 9457 (`application/problem+json`).
 * `slug` donne le type `/problems/<slug>` (D-35) : relatif, indépendant du déploiement et du nom de code.
 */
export class ProblemError extends Error {
  readonly status: number;
  readonly slug: string;
  readonly title: string;
  readonly detail: string | undefined;
  readonly headers: Readonly<Record<string, string>>;
  /** Membres d'extension (RFC 9457 §3.2), au premier niveau du corps ; jamais un membre standard. */
  readonly extensions: Readonly<Record<string, string>>;

  constructor(opts: {
    status: number;
    slug: string;
    title: string;
    detail?: string;
    headers?: Record<string, string>;
    extensions?: Readonly<Record<string, string>>;
  }) {
    super(opts.title);
    this.name = 'ProblemError';
    this.status = opts.status;
    this.slug = opts.slug;
    this.title = opts.title;
    this.detail = opts.detail;
    this.headers = opts.headers ?? {};
    this.extensions = opts.extensions ?? {};
  }
}

/** Membres que le serveur écrit lui-même : une extension ne les remplace jamais. */
const RESERVED_MEMBERS = new Set([
  'type',
  'title',
  'status',
  'detail',
  'instance',
  'errors',
  'requestId',
]);

interface Problem {
  status: number;
  slug: string;
  title: string;
  detail?: string | undefined;
  errors?: readonly { path: string; code: string }[];
  extensions?: Readonly<Record<string, string>>;
}

/** Erreurs de protocole (statut < 500) levées par Fastify lui-même : titre générique, jamais le message. */
const CLIENT_ERRORS: Readonly<Record<number, { slug: string; title: string }>> = {
  400: { slug: 'bad-request', title: 'Requête invalide' },
  404: { slug: 'not-found', title: 'Ressource introuvable' },
  405: { slug: 'method-not-allowed', title: 'Méthode non autorisée' },
  406: { slug: 'not-acceptable', title: 'Format de réponse non disponible' },
  413: { slug: 'payload-too-large', title: 'Corps de requête trop volumineux' },
  415: { slug: 'unsupported-media-type', title: 'Type de contenu non pris en charge' },
};

function send(
  request: FastifyRequest,
  reply: FastifyReply,
  problem: Problem,
  headers: Readonly<Record<string, string>> = {},
): FastifyReply {
  const extensions = Object.entries(problem.extensions ?? {}).filter(
    ([name]) => !RESERVED_MEMBERS.has(name),
  );
  const body = {
    ...Object.fromEntries(extensions),
    type: `/problems/${problem.slug}`,
    title: problem.title,
    status: problem.status,
    ...(problem.detail === undefined ? {} : { detail: problem.detail }),
    ...(problem.errors === undefined ? {} : { errors: problem.errors }),
    requestId: request.id,
  };
  return reply
    .status(problem.status)
    .headers(headers)
    .type('application/problem+json; charset=utf-8')
    .send(JSON.stringify(body));
}

/** Gestionnaires d'erreur et de route inconnue : toute erreur devient un problème RFC 9457. */
export function registerProblemHandling(app: AnyFastifyInstance): void {
  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof ProblemError) {
      return send(request, reply, error, error.headers);
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      // Chemin et code seulement : les messages de Zod peuvent citer la valeur reçue.
      const context = error.validationContext ?? '';
      return send(request, reply, {
        status: 400,
        slug: 'validation-failed',
        title: 'Données invalides',
        errors: error.validation.map((v) => ({
          path: `${context}${v.instancePath}`,
          code: v.keyword,
        })),
      });
    }
    const status = (error as Partial<FastifyError>).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      const known = CLIENT_ERRORS[status] ?? { slug: 'client-error', title: 'Requête refusée' };
      return send(request, reply, { status, ...known });
    }
    // Erreur inattendue : ni message, ni pile dans la réponse ; le journal garde le nom et le code.
    request.log.error(
      {
        requestId: request.id,
        error: error instanceof Error ? error.name : typeof error,
        code: (error as { code?: unknown }).code,
      },
      'erreur interne',
    );
    return send(request, reply, { status: 500, slug: 'internal-error', title: 'Erreur interne' });
  });

  app.setNotFoundHandler((request, reply) =>
    send(request, reply, {
      status: 404,
      ...(CLIENT_ERRORS[404] as { slug: string; title: string }),
    }),
  );
}
