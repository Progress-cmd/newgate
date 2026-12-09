// Client JMAP interne de core vers Stalwart (D-60) : toujours l'adresse interne, jamais les URL
// publiques de la session ; délai par requête ; réponse bornée ; erreurs sans corps de Stalwart.
import {
  BlobTooLargeError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';

/** Taille maximale d'une réponse de Stalwart lue par core. */
export const MAX_RESPONSE_BYTES = 5 * 2 ** 20;
/** Délai par requête (D-60) ; l'import passe 30 s. */
export const DEFAULT_TIMEOUT_MS = 5_000;

export interface JmapSession {
  primaryAccounts: Record<string, string>;
}

export interface JmapCallOptions {
  /** Délai de la requête (5 s par défaut, 30 s pour un import, D-60). */
  timeoutMs?: number;
  /** Taille maximale de la réponse (5 Mio par défaut ; plus pour le `parse` d'un import, D-64). */
  maxResponseBytes?: number;
}

export interface JmapClient {
  session(token: string): Promise<JmapSession>;
  call(
    token: string,
    using: readonly string[],
    methodCalls: readonly unknown[],
    opts?: JmapCallOptions,
  ): Promise<{ methodResponses: unknown[] }>;
  /** Envoie un contenu d'au plus `maxBytes` octets (lu en entier avant l'envoi). */
  upload(
    token: string,
    accountId: string,
    body: ReadableStream<Uint8Array>,
    type: string,
    maxBytes: number,
    opts?: { timeoutMs?: number },
  ): Promise<{ blobId: string }>;
}

/** Garde le chemin d'une URL de Stalwart (publique ou relative) et la pose sur la base interne. */
export function internalUrl(url: string, baseUrl: string): string {
  const parsed = new URL(url, 'http://stalwart.invalid');
  return `${baseUrl.replace(/\/+$/, '')}${parsed.pathname}${parsed.search}`;
}

/** Lit un flux en entier, en refusant au-delà de `max` octets. */
async function readLimited(
  body: ReadableStream<Uint8Array>,
  max: number,
  tooLarge: () => Error,
): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function createJmapClient(opts: { baseUrl: string; fetch?: typeof fetch }): JmapClient {
  const doFetch = opts.fetch ?? fetch;
  const url = (path: string) => internalUrl(path, opts.baseUrl);

  async function request(
    target: string,
    token: string,
    init: { method: string; body?: Uint8Array | string; type?: string },
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxResponseBytes = MAX_RESPONSE_BYTES,
  ): Promise<unknown> {
    let response: Response;
    try {
      response = await doFetch(target, {
        method: init.method,
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/json',
          ...(init.type === undefined ? {} : { 'content-type': init.type }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new StalwartUnavailableError('requête impossible', { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new StalwartUnavailableError(`HTTP ${String(response.status)}`);
    }
    const bytes =
      response.body === null
        ? new Uint8Array()
        : await readLimited(
            response.body,
            maxResponseBytes,
            () => new StalwartResponseTooLargeError(),
          );
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch (error) {
      throw new StalwartUnavailableError('réponse illisible', { cause: error });
    }
  }

  return {
    async session(token) {
      const body = (await request(url('/jmap/session'), token, { method: 'GET' })) as {
        primaryAccounts?: unknown;
      };
      const accounts = body.primaryAccounts;
      if (accounts === null || typeof accounts !== 'object') {
        throw new StalwartUnavailableError('session sans compte');
      }
      return { primaryAccounts: accounts as Record<string, string> };
    },
    async call(token, using, methodCalls, callOpts = {}) {
      const body = (await request(
        url('/jmap/'),
        token,
        {
          method: 'POST',
          type: 'application/json',
          body: JSON.stringify({ using, methodCalls }),
        },
        callOpts.timeoutMs,
        callOpts.maxResponseBytes,
      )) as { methodResponses?: unknown };
      if (!Array.isArray(body.methodResponses)) {
        throw new StalwartUnavailableError('réponse sans methodResponses');
      }
      return { methodResponses: body.methodResponses };
    },
    async upload(token, accountId, body, type, maxBytes, uploadOpts = {}) {
      const bytes = await readLimited(body, maxBytes, () => new BlobTooLargeError());
      const result = (await request(
        url(`/jmap/upload/${encodeURIComponent(accountId)}/`),
        token,
        { method: 'POST', type, body: bytes },
        uploadOpts.timeoutMs,
      )) as { blobId?: unknown };
      if (typeof result.blobId !== 'string')
        throw new StalwartUnavailableError('envoi sans blobId');
      return { blobId: result.blobId };
    },
  };
}
