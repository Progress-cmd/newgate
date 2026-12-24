// Contenus dans S3 (SeaweedFS), en flux et en multipart : mémoire bornée à partSize × queueSize par
// transfert (D-42). Les clés ne viennent que de blobKey (D-23, D-44).
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  AbortMultipartUploadCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListMultipartUploadsCommand,
  NoSuchKey,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { UploadSizeMismatchError } from '../../domain/errors.ts';

/** Aucun objet sous cette clé : jamais écrit, ou déjà effacé. */
export class BlobNotFoundError extends Error {
  constructor(cause: unknown) {
    super('Contenu absent du stockage', { cause });
    this.name = 'BlobNotFoundError';
  }
}

export interface BlobStorage {
  /**
   * Écrit le flux sous `key`. Il doit faire exactement `size` octets, ou `size` au plus avec `atMost`, sinon rien
   * n'est gardé.
   */
  put(
    key: string,
    body: ReadableStream<Uint8Array>,
    size: number,
    opts?: { atMost?: boolean },
  ): Promise<{ sha256: Buffer; bytes: number }>;
  /** Lit l'objet, ou la plage `start`–`end` (bornes comprises). BlobNotFoundError s'il n'existe pas. */
  get(
    key: string,
    range?: { start: number; end: number },
  ): Promise<{ body: ReadableStream<Uint8Array>; size: number }>;
  /** Efface l'objet ; sans effet s'il n'existe pas. */
  delete(key: string): Promise<void>;
  /** Abandonne les envois multipart inachevés sous `key`. */
  abortUploads(key: string): Promise<void>;
}

export interface S3BlobStorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Taille d'une partie (5 Mio au minimum pour S3). Défaut : 8 Mio. */
  partSizeBytes?: number;
  /** Parties envoyées en parallèle par transfert. Défaut : 4. */
  queueSize?: number;
  /** Connexions simultanées vers S3. Défaut : 320 (64 transferts × 4 parties, plus une marge). */
  maxSockets?: number;
  /** Délai d'inactivité, et d'attente de la réponse, d'une requête S3. Défaut : 120 s. */
  idleTimeoutMs?: number;
}

/**
 * Connexions du client S3 (D-51) : assez de sockets pour toutes les places du sémaphore (le SDK
 * n'en ouvre que 50 par défaut), et des délais pour qu'un S3 muet ne bloque pas un transfert, ni
 * sa place, indéfiniment. Le délai d'inactivité dépasse la fenêtre du débit minimal.
 * `requestTimeout` seul ne fait qu'écrire un avertissement : il faut `throwOnRequestTimeout`, et
 * `socketTimeout` couvre aussi un corps de réponse qui cesse d'arriver.
 */
export function s3RequestHandlerOptions(config: { maxSockets?: number; idleTimeoutMs?: number }) {
  const agent = { keepAlive: true, maxSockets: config.maxSockets ?? 320 };
  const idle = config.idleTimeoutMs ?? 120_000;
  return {
    connectionTimeout: 5_000,
    requestTimeout: idle,
    throwOnRequestTimeout: true,
    socketTimeout: idle,
    httpAgent: agent,
    httpsAgent: agent,
  };
}

/** Clé S3 d'un contenu : `t/{tenant_id}/drive/{blob_id}`, jamais dérivée d'un nom (D-23). */
export function blobKey(tenantId: string, blobId: string): string {
  return `t/${tenantId}/drive/${blobId}`;
}

/** Stockage S3 avec ses opérations d'exploitation. */
export interface S3BlobStorage extends BlobStorage {
  /** Vérifie que le bucket répond (HeadBucket) : sonde de disponibilité. */
  ping(): Promise<void>;
  /** Crée le bucket s'il n'existe pas (pile de dev, tests). */
  ensureBucket(): Promise<void>;
  close(): void;
}

export function createS3BlobStorage(config: S3BlobStorageConfig): S3BlobStorage {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: true,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    requestHandler: s3RequestHandlerOptions(config),
  });
  const Bucket = config.bucket;

  async function remove(key: string): Promise<void> {
    await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
  }

  async function abortUploads(key: string): Promise<void> {
    const listed = await client.send(new ListMultipartUploadsCommand({ Bucket, Prefix: key }));
    for (const u of listed.Uploads ?? []) {
      if (u.Key !== key || u.UploadId === undefined) continue;
      await client.send(
        new AbortMultipartUploadCommand({ Bucket, Key: key, UploadId: u.UploadId }),
      );
    }
  }

  return {
    async put(key, body, size, opts = {}) {
      const hash = createHash('sha256');
      let bytes = 0;
      // Compte et hache au passage ; coupe dès que le flux dépasse la taille annoncée.
      async function* metered(): AsyncGenerator<Uint8Array> {
        for await (const chunk of body) {
          bytes += chunk.length;
          if (bytes > size) {
            throw new UploadSizeMismatchError();
          }
          hash.update(chunk);
          yield chunk;
        }
      }
      const upload = new Upload({
        client,
        params: { Bucket, Key: key, Body: Readable.from(metered()) },
        partSize: config.partSizeBytes ?? 8 * 2 ** 20,
        queueSize: config.queueSize ?? 4,
        leavePartsOnError: false,
      });
      try {
        await upload.done();
      } catch (error) {
        await Promise.allSettled([remove(key), abortUploads(key)]);
        throw bytes > size ? new UploadSizeMismatchError() : error;
      }
      if (bytes !== size && opts.atMost !== true) {
        await remove(key);
        throw new UploadSizeMismatchError();
      }
      return { sha256: hash.digest(), bytes };
    },

    async get(key, range) {
      const result = await client
        .send(
          new GetObjectCommand({
            Bucket,
            Key: key,
            ...(range === undefined
              ? {}
              : { Range: `bytes=${String(range.start)}-${String(range.end)}` }),
          }),
        )
        .catch((error: unknown) => {
          throw error instanceof NoSuchKey ? new BlobNotFoundError(error) : error;
        });
      if (result.Body === undefined) throw new Error('objet S3 sans contenu');
      return {
        body: result.Body.transformToWebStream() as ReadableStream<Uint8Array>,
        size: result.ContentLength ?? 0,
      };
    },

    delete: remove,
    abortUploads,
    async ping() {
      await client.send(new HeadBucketCommand({ Bucket }));
    },
    async ensureBucket() {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
      } catch {
        await client.send(new CreateBucketCommand({ Bucket }));
      }
    },
    close: () => {
      client.destroy();
    },
  };
}
