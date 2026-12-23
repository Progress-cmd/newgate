// Client JMAP interne de core vers Stalwart (D-60) : toujours l'adresse interne, jamais les URL
// publiques de la session ; délai par requête ; réponse bornée ; erreurs sans corps de Stalwart.
import {
  BlobTooLargeError,
  NotFoundError,
  StalwartResponseTooLargeError,
  StalwartUnavailableError,
} from '../domain/errors.ts';

/** Taille maximale d'une réponse de Stalwart lue par core. */
export const MAX_RESPONSE_BYTES = 5 * 2 ** 20;
/** Délai par requête (D-60) ; l'import passe 30 s. */
export const DEFAULT_TIMEOUT_MS = 5_000;
/** Durée maximale d'un téléchargement, au rythme du client qui le lit. */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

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
  /**
   * Envoie un contenu au fil de sa lecture (D-76) ; au-delà de `maxBytes` octets, l'envoi est
   * interrompu et Stalwart ne garde rien.
   */
  upload(
    token: string,
    accountId: string,
    body: ReadableStream<Uint8Array>,
    type: string,
    maxBytes: number,
    opts?: { timeoutMs?: number },
  ): Promise<{ blobId: string }>;
  /** Contenu d'un blob, en flux ; NotFoundError s'il n'existe pas ou n'est pas à ce compte. */
  download(token: string, accountId: string, blobId: string): Promise<JmapBlob>;
}

export interface JmapBlob {
  type: string;
  size: number;
  body: ReadableStream<Uint8Array>;
}

/** Garde le chemin d'une URL de Stalwart (publique ou relative) et la pose sur la base interne. */
export function internalUrl(url: string, baseUrl: string): string {
  const parsed = new URL(url, 'http://stalwart.invalid');
  return `${baseUrl.replace(/\/+$/, '')}${parsed.pathname}${parsed.search}`;
}

/** Lit un flux en entier, en refusant au-delà de `max` octets. */
export async function readLimited(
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

/** Laisse passer au plus `max` octets, puis fait échouer le flux. */
function limited(max: number, onExceeded: () => void) {
  let size = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size <= max) {
        controller.enqueue(chunk);
        return;
      }
      onExceeded();
      controller.error(new BlobTooLargeError());
    },
  });
}

export function createJmapClient(opts: { baseUrl: string; fetch?: typeof fetch }): JmapClient {
  const doFetch = opts.fetch ?? fetch;
  const url = (path: string) => internalUrl(path, opts.baseUrl);

  async function request(
    target: string,
    token: string,
    init: { method: string; body?: ReadableStream<Uint8Array> | string; type?: string },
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
        // Exigé par fetch pour un corps en flux.
        ...(typeof init.body === 'object' ? { duplex: 'half' as const } : {}),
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
      const limit = { exceeded: false };
      const source = body.pipeThrough(
        limited(maxBytes, () => {
          limit.exceeded = true;
        }),
      );
      let result: { blobId?: unknown };
      try {
        result = (await request(
          url(`/jmap/upload/${encodeURIComponent(accountId)}/`),
          token,
          { method: 'POST', type, body: source },
          uploadOpts.timeoutMs,
        )) as { blobId?: unknown };
      } catch (error) {
        throw limit.exceeded ? new BlobTooLargeError() : error;
      }
      if (typeof result.blobId !== 'string')
        throw new StalwartUnavailableError('envoi sans blobId');
      return { blobId: result.blobId };
    },
    async download(token, accountId, blobId) {
      // 5 s pour les en-têtes ; le corps suit le rythme du client, sous une durée maximale.
      const headers = new AbortController();
      const timer = setTimeout(() => {
        headers.abort();
      }, DEFAULT_TIMEOUT_MS);
      let response: Response;
      try {
        response = await doFetch(
          url(`/jmap/download/${encodeURIComponent(accountId)}/${encodeURIComponent(blobId)}/blob`),
          {
            headers: { authorization: `Bearer ${token}` },
            redirect: 'error',
            signal: AbortSignal.any([headers.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]),
          },
        );
      } catch (error) {
        throw new StalwartUnavailableError('requête impossible', { cause: error });
      } finally {
        clearTimeout(timer);
      }
      const size = Number(response.headers.get('content-length') ?? Number.NaN);
      if (!response.ok || response.body === null || !Number.isSafeInteger(size)) {
        await response.body?.cancel();
        if (response.status === 404) throw new NotFoundError();
        throw new StalwartUnavailableError(`HTTP ${String(response.status)}`);
      }
      return {
        type: response.headers.get('content-type') ?? 'application/octet-stream',
        size,
        body: response.body,
      };
    },
  };
}
