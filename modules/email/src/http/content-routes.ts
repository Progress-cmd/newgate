// Origine de contenu (D-77) : seul endroit où le contenu d'un message est servi à un navigateur. Ni
// cookie, ni jeton, ni script ; l'URL porte un ticket court. Ces routes ne répondent que sur l'hôte
// de contenu, jamais sur celui de l'appli : un message n'a jamais la même origine qu'elle.
import { Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route
import { StalwartResponseTooLargeError, StalwartUnavailableError } from '@newgate/module-mail';
import { type AnyFastifyInstance, contentDisposition } from '@newgate/platform/http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { EmailApi } from '../application/email.ts';
import { BusyError } from '../domain/errors.ts';

/** Un ticket n'apparaît jamais dans un journal. */
export const redactContentTicket = (url: string): string =>
  url.replace(/^\/([ma])\/.*$/, '/$1/[ticket]');

function contentHeaders(appOrigin: string, images: string): Record<string, string> {
  return {
    'content-security-policy': [
      'sandbox allow-popups allow-popups-to-escape-sandbox',
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      `img-src ${images}`,
      "form-action 'none'",
      "base-uri 'none'",
      `frame-ancestors ${appOrigin}`,
    ].join('; '),
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-dns-prefetch-control': 'off',
    'cache-control': 'private, no-store',
  };
}

const NOTICES = {
  fr: 'Ce message n’est plus affiché ici. Rouvrez-le.',
  en: 'This message is no longer shown here. Open it again.',
} as const;

/** Caractères invisibles ou qui inversent l'affichage (RTLO) : un nom ne peut pas cacher son extension. */
const visibleName = (name: string) => name.replace(/[\p{Cf}\p{Cc}]/gu, '_').slice(0, 200);

export function registerEmailContentRoutes(
  app: AnyFastifyInstance,
  deps: {
    email: Pick<EmailApi, 'openHtml' | 'openAttachment'>;
    /** Origine de contenu et origine de l'appli, sans barre finale. */
    contentUrl: string;
    appUrl: string;
  },
): void {
  const contentHost = new URL(deps.contentUrl).host;
  const headers = (images = 'data:') => contentHeaders(deps.appUrl, images);

  function notice(request: FastifyRequest, reply: FastifyReply, status: 404 | 503) {
    const language = /^\s*en\b/i.test(request.headers['accept-language'] ?? '') ? 'en' : 'fr';
    return reply
      .status(status)
      .headers(headers())
      .type('text/html; charset=utf-8')
      .send(`<!doctype html>\n<html lang="${language}"><p>${NOTICES[language]}</p></html>`);
  }

  async function guarded(
    request: FastifyRequest,
    reply: FastifyReply,
    serve: (ticket: string) => Promise<unknown>,
  ) {
    if (request.host.toLowerCase() !== contentHost) return notice(request, reply, 404);
    try {
      return await serve((request.params as { '*': string })['*']);
    } catch (error) {
      if (
        error instanceof BusyError ||
        error instanceof StalwartUnavailableError ||
        error instanceof StalwartResponseTooLargeError
      ) {
        return notice(request, reply, 503);
      }
      throw error;
    }
  }

  // Pas de HEAD automatique : il lirait le contenu entier pour le jeter.
  const options = { exposeHeadRoute: false, schema: { hide: true } } as const;

  // Joker plutôt que paramètre : un ticket dépasse la longueur admise pour un paramètre (100).
  app.get('/m/*', options, (request, reply) =>
    guarded(request, reply, async (ticket) => {
      const served = await deps.email.openHtml(ticket);
      if (served === null) return notice(request, reply, 404);
      // HTML assaini (liste blanche), sur une origine à part, sous CSP `sandbox` sans script.
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
      return reply
        .headers(headers(served.remoteImages ? 'data: https:' : 'data:'))
        .type('text/html; charset=utf-8')
        .send(served.html);
    }),
  );

  app.get('/a/*', options, (request, reply) =>
    guarded(request, reply, async (ticket) => {
      const served = await deps.email.openAttachment(ticket);
      if (served === null) return notice(request, reply, 404);
      return reply
        .headers(headers())
        .header(
          'content-disposition',
          contentDisposition(visibleName(served.name), served.disposition),
        )
        .header('content-length', served.size)
        .type(served.type)
        .send(Readable.fromWeb(served.body as never));
    }),
  );
}
