// Aperçus sur l'origine de contenu (D-94) : `GET /d` sert les octets à la page de visionneuse, qui vit en origine
// opaque. Ni cookie ni jeton : le ticket, dans l'en-tête `Authorization: Ticket …`, jamais dans l'adresse, donc dans
// aucun journal ni cache. CORS ouvert et sans identifiants : sans ticket, une page tierce n'obtient rien.
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route
import { clientAddressKey } from '@newgate/platform';
import { type AnyFastifyInstance, ProblemError } from '@newgate/platform/http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { type DriveApi, PREVIEW_SECURITY_HEADERS } from '../application/drive.ts';
import { DEFAULT_DRIVE_LIMITS, type DriveLimits } from './routes.ts';
import {
  acquireTransfer,
  createCheckGate,
  createTransferGate,
  meteredDownload,
  PREVIEW_CHECK_LIMITS,
  type Release,
  type TransferGate,
} from './transfers.ts';

const CORS = { 'access-control-allow-origin': '*' } as const;

/** Chemin des octets d'un aperçu, sur l'hôte de contenu. Exporté pour ce que core pose avant la route. */
export const PREVIEW_PATH = '/d';

/**
 * Ce qui permet à la page de lire le statut et les en-têtes d'une réponse de `GET /d`. Exporté pour les refus
 * prononcés avant la route (limiteur par adresse de core).
 */
export const PREVIEW_CORS_HEADERS = {
  ...CORS,
  // pdf.js ne lit par plages que s'il voit `Accept-Ranges` et `Content-Length` (mesuré à la tâche 2).
  'access-control-expose-headers':
    'content-length, content-range, accept-ranges, content-type, retry-after',
} as const;

/** En-têtes de toute réponse à `GET /d`, refus compris : la page doit pouvoir lire le statut. */
const RESPONSE_HEADERS = {
  ...PREVIEW_SECURITY_HEADERS,
  ...PREVIEW_CORS_HEADERS,
};

const AUTHORIZATION = /^Ticket ([A-Za-z0-9._-]{1,128})$/i;

const notFound = () =>
  new ProblemError({ status: 404, slug: 'not-found', title: 'Ressource introuvable' });

export function registerDriveContentRoutes(
  app: AnyFastifyInstance,
  deps: {
    drive: Pick<DriveApi, 'openPreview'>;
    /** Origine de contenu, sans barre finale. */
    contentUrl: string;
    limits?: Partial<DriveLimits>;
    /** Places de transfert de l'instance, à partager avec les autres routes ; propres par défaut. */
    transfers?: TransferGate;
  },
): void {
  const contentHost = new URL(deps.contentUrl).host;
  const limits = { ...DEFAULT_DRIVE_LIMITS, ...deps.limits };
  const transfers =
    deps.transfers ??
    createTransferGate({ global: limits.transfersGlobal, perUser: limits.transfersPerUser });
  // Avant la base : un ticket, sans jeton, ne doit pas pouvoir occuper le pool de tous les tenants.
  const checks = createCheckGate(PREVIEW_CHECK_LIMITS);
  const onContentHost = (request: FastifyRequest) => request.host.toLowerCase() === contentHost;

  // Pas de HEAD automatique : il lirait l'objet entier pour le jeter, et consommerait un usage du ticket.
  const options = { exposeHeadRoute: false, schema: { hide: true } } as const;

  // Requête préalable du navigateur : elle ne porte pas le ticket, sa réponse ne dit rien.
  app.options(PREVIEW_PATH, options, (request, reply) => {
    if (!onContentHost(request)) throw notFound();
    return reply
      .status(204)
      .headers({
        ...CORS,
        'access-control-allow-headers': 'authorization, range',
        'access-control-max-age': '600',
      })
      .send();
  });

  app.get(PREVIEW_PATH, options, async (request, reply) => {
    if (!onContentHost(request)) throw notFound();
    reply.headers(RESPONSE_HEADERS);
    // Une navigation ou un élément de page ne passent pas : seule une lecture par script (D-94).
    const destination = request.headers['sec-fetch-dest'];
    if (destination !== undefined && destination !== 'empty') throw notFound();
    const ticket = AUTHORIZATION.exec(request.headers.authorization ?? '')?.[1];
    const ifRange = request.headers['if-range'];
    if (ticket === undefined || Array.isArray(ifRange)) throw notFound();
    return serve(request, reply, ticket, ifRange);
  });

  async function serve(
    request: FastifyRequest,
    reply: FastifyReply,
    ticket: string,
    ifRange: string | undefined,
  ) {
    let release: Release = () => undefined;
    let closed = false;
    // Écouté avant toute attente : une connexion fermée entre-temps ne garde pas de place.
    reply.raw.once('close', () => {
      closed = true;
      release();
    });
    let response;
    try {
      response = await deps.drive.openPreview(ticket, request.headers.range, {
        ...(ifRange === undefined ? {} : { ifRange }),
        guard: (check) =>
          checks(`ip:${clientAddressKey(request.ip)}`, () => {
            // Parti pendant son attente : ni vérification, ni usage du ticket. La réponse se perd.
            if (closed) throw notFound();
            return check();
          }),
        admit: (userKey) => {
          release = acquireTransfer(transfers, userKey, 'preview');
          if (closed) release();
        },
      });
    } catch (error) {
      release();
      throw error;
    }
    if (response === null) throw notFound();
    reply.status(response.status).headers(response.headers);
    // Débit minimal, comme un téléchargement (D-51).
    const body =
      response.body === null
        ? ''
        : meteredDownload(Readable.fromWeb(response.body as never), limits.minimumRate);
    // Image ou PDF d'un type reconnu, nosniff et CSP sandbox (PREVIEW_SECURITY_HEADERS), lu par script seulement.
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
    return reply.send(body);
  }
}
