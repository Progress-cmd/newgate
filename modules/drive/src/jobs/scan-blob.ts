// Gestionnaire d'analyse du worker (D-89) : lit le contenu en flux depuis S3, le passe à clamd, écrit le verdict.
// Il tourne connecté en `ngw_drive` (colonnes d'analyse de `drive.blobs` seulement) et ne journalise que des
// identifiants : ni nom de fichier, ni contenu, ni message d'erreur.
import { createHash } from 'node:crypto';
import {
  type ClaimFilter,
  type EventHandlers,
  type ModuleDatabase,
  parseTenantId,
} from '@newgate/platform';
import { sql } from 'drizzle-orm';
import { JPEG_SCAN_LIMIT, sniffMedia } from '../domain/media.ts';
import { createMacroFinder } from '../domain/macros.ts';
import { createLockFinder } from '../domain/protection.ts';
import type { ScanReason } from '../domain/scan.ts';
import { classify, type Verdict } from '../domain/verdict.ts';
import { BLOB_RESCAN, BLOB_STORED, blobScanSchema } from '../events.ts';
import type { Scanner } from '../infra/clamav/clamd.ts';
import {
  createZipFinder,
  type Fragment,
  type ReadAgainHooks,
  readAgain,
  type ZipMarks,
} from '../infra/zip-check.ts';
import { BlobNotFoundError, blobKey, type BlobStorage } from '../infra/s3/blob-storage.ts';

/** Voie du worker, de même forme que `Lane` de `@newgate/worker` (le module ne dépend pas de l'appli). */
export interface ScanLane {
  name: string;
  filter: ClaimFilter;
  batchSize: number;
  leaseSeconds: number;
}

/** Journal : les seules méthodes utilisées, compatibles avec pino. */
export interface ScanLogger {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

/** L'analyse n'a pas rendu de verdict : l'événement sera repris (D-91). Le code n'est jamais un message d'erreur. */
export class ScanFailedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`analyse sans verdict (${code})`);
    this.name = 'ScanFailedError';
    this.code = code;
  }
}

/** Bail de la voie d'analyse (D-89). */
export const SCAN_LEASE_SECONDS = 900;
/** `MaxScanTime` de clamd (5 min) : un test le compare à `clamd.conf`. */
export const CLAMD_MAX_SCAN_TIME_MS = 300_000;
/** `MaxFileSize` et `MaxScanSize` de clamd, comparés de même : la seconde lecture (D-122) s'y tient. */
export const CLAMD_MAX_FILE_BYTES = 2 ** 30;
export const CLAMD_MAX_SCAN_BYTES = 2 * 2 ** 30;
/** Temps gardé sur le bail pour écrire le verdict après la seconde lecture. */
const VERDICT_MARGIN_MS = 15_000;
/** Plafond du délai : sous le bail, avec de la marge pour `version()` et l'écriture du verdict. */
export const SCAN_TIMEOUT_CAP_MS = 840_000;

/**
 * Délai d'une analyse : `MaxScanTime` de clamd, plus 60 s, plus 1 s par 10 Mio (l'envoi du flux), au plus 840 s.
 * Un contenu de 1 Gio (114 s d'analyse seule, tâche 2) tient avec une grande marge.
 */
export function scanTimeoutMs(sizeBytes: number): number {
  return Math.min(
    CLAMD_MAX_SCAN_TIME_MS + 60_000 + Math.ceil(sizeBytes / (10 * 2 ** 20)) * 1000,
    SCAN_TIMEOUT_CAP_MS,
  );
}

type BlobRow = {
  size_bytes: string;
  sha256: Buffer;
  scan_seq: string;
  scanned_seq: string | null;
};

/**
 * Flux de l'objet, vérifié au passage : à la fin, la taille et le SHA-256 calculés doivent égaler ceux de `blobs`,
 * sinon le flux échoue **avant** sa fermeture et le client clamd n'envoie jamais la fin d'INSTREAM. Garde aussi les
 * premiers octets (type, dimensions), et reconnaît un document protégé par mot de passe (D-115) ou un ancien format à macros
 * (D-125), et relève les places où une archive peut commencer (D-131).
 */
function verified(
  source: ReadableStream<Uint8Array>,
  expected: { size: number; sha256: Buffer },
): {
  stream: ReadableStream<Uint8Array>;
  head: () => Uint8Array;
  locked: () => boolean;
  macros: () => boolean;
  marks: () => ZipMarks | null;
  /** Vrai si la taille ou l'empreinte lues diffèrent de `blobs`. */
  mismatch: () => boolean;
} {
  let mismatched = false;
  const finder = createLockFinder();
  const macros = createMacroFinder();
  const archives = createZipFinder();
  const hash = createHash('sha256');
  const head = Buffer.alloc(Math.min(expected.size, JPEG_SCAN_LIMIT));
  let seen = 0;
  const check = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.length;
      if (seen > expected.size) {
        mismatched = true;
        throw new ScanFailedError('integrity');
      }
      hash.update(chunk);
      finder.push(chunk);
      macros.push(chunk);
      archives.push(chunk);
      const at = seen - chunk.length;
      if (at < head.length) head.set(chunk.subarray(0, head.length - at), at);
      controller.enqueue(chunk);
    },
    flush() {
      if (seen !== expected.size || !hash.digest().equals(expected.sha256)) {
        mismatched = true;
        throw new ScanFailedError('integrity');
      }
    },
  });
  return {
    mismatch: () => mismatched,
    stream: source.pipeThrough(check),
    locked: finder.locked,
    macros: macros.found,
    marks: archives.marks,
    head: () => head.subarray(0, Math.min(seen, head.length)),
  };
}

function streamOf(parts: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = parts[Symbol.asyncIterator]();
  return new ReadableStream({
    async pull(controller) {
      const next = await iterator.next();
      if (next.done === true) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

export function createDriveScanHandlers(deps: {
  db: ModuleDatabase;
  storage: BlobStorage;
  scanner: Scanner;
  /** Au-delà : `unscannable` / `too_large`, sans rien envoyer à clamd (D-89). */
  maxBytes: number;
  logger: ScanLogger;
}): { handlers: EventHandlers; lane: ScanLane } {
  const { db, storage, scanner, logger } = deps;

  async function readBlob(tenant: ReturnType<typeof parseTenantId>, blobId: string) {
    return db.withTenant(tenant, async (tx) => {
      const result = await tx.execute<BlobRow>(sql`
        select size_bytes::text as size_bytes, sha256, scan_seq::text as scan_seq,
               scanned_seq::text as scanned_seq
          from drive.blobs where blob_id = ${blobId}::uuid`);
      return result.rows[0] ?? null;
    });
  }

  /**
   * Écrit le verdict de la génération `seq`, et seulement elle : un verdict périmé n'écrase jamais un rescan, un
   * verdict déjà rendu n'est pas réécrit. Un verdict écrit efface toujours la libération, même entre deux statuts
   * bloqués. `media_type` et `media_pixels` ne sont posés que pour un contenu `clean`.
   */
  async function writeVerdict(
    tenant: ReturnType<typeof parseTenantId>,
    blobId: string,
    seq: number,
    verdict: Verdict,
    engine: string,
    media: { type: string; pixels: number | null } | null,
    { locked, macros }: { locked: boolean | null; macros: boolean | null },
  ): Promise<boolean> {
    const reason: ScanReason | null = verdict.status === 'unscannable' ? verdict.reason : null;
    const signature = verdict.status === 'clean' ? null : verdict.signature;
    const mediaType = verdict.status === 'clean' && media !== null ? media.type : null;
    const mediaPixels =
      verdict.status === 'clean' && media !== null && media.type.startsWith('image/')
        ? media.pixels
        : null;
    return db.withTenant(tenant, async (tx) => {
      const result = await tx.execute(sql`
        update drive.blobs
           set scan_status = ${verdict.status}, scan_reason = ${reason}, scan_signature = ${signature},
               scanned_at = now(), scan_engine = ${engine}, scanned_seq = ${seq},
               media_type = ${mediaType}, media_pixels = ${mediaPixels}::bigint,
               locked = ${locked}, macros = ${macros}, read_through = ${verdict.status === 'clean'},
               released_at = null, released_by = null
         where blob_id = ${blobId}::uuid and scan_seq = ${seq}
           and (scanned_seq is null or scanned_seq < ${seq})
        returning blob_id`);
      return result.rows.length > 0;
    });
  }

  /** Écart de taille ou d'empreinte : le stockage ne rend pas ce qui a été écrit (compromission possible), pas une panne. */
  function integrityAlert(blobId: string): void {
    logger.error(
      { blobId, code: 'integrity' },
      'contenu différent de celui enregistré : analyse refusée',
    );
  }

  /**
   * Seconde lecture d'un contenu que clamd dit sain (D-122) : la raison pour laquelle il ne l'est pas, ou null. Le flux
   * est vérifié comme le premier. Une panne n'est pas un verdict : l'événement est repris.
   */
  async function secondRead(
    key: string,
    blob: { blobId: string; size: number; sha256: Buffer },
    first: Pick<ReturnType<typeof verified>, 'head' | 'marks'>,
    signal: AbortSignal,
    hooks: ReadAgainHooks,
  ): Promise<ScanReason | null> {
    /** Les flux lus en entier, donc comparés à l'empreinte. */
    const whole: ReturnType<typeof verified>[] = [];
    try {
      return await readAgain(
        {
          head: first.head(),
          marks: first.marks(),
          size: blob.size,
          open: async (range) => {
            const all = range.start === 0 && range.end === blob.size - 1;
            const { body } = await storage.get(key, all ? undefined : range);
            const checked = all ? verified(body, blob) : null;
            if (checked !== null) whole.push(checked);
            return (checked?.stream ?? body).pipeThrough(new TransformStream(), { signal });
          },
        },
        { maxEntryBytes: CLAMD_MAX_FILE_BYTES, maxTotalBytes: CLAMD_MAX_SCAN_BYTES },
        hooks,
      );
    } catch (error) {
      if (whole.some((checked) => checked.mismatch())) {
        integrityAlert(blob.blobId);
        throw new ScanFailedError('integrity');
      }
      if (error instanceof ScanFailedError) throw error;
      throw new ScanFailedError('second-read');
    }
  }

  /** Fait lire à clamd un morceau du contenu qu'il n'a pas lu de lui-même (D-126, D-131). */
  async function scanFragment(
    blobId: string,
    fragment: Fragment,
    signal: AbortSignal,
  ): Promise<Verdict> {
    const stream = streamOf(await fragment.open());
    const limit = AbortSignal.timeout(scanTimeoutMs(fragment.size));
    const result = await scanner.scan(stream, fragment.size, AbortSignal.any([signal, limit]));
    if (result.kind === 'error') {
      logger.warn({ blobId, code: result.code }, 'analyse sans verdict');
      throw new ScanFailedError(result.code);
    }
    return classify(result);
  }

  async function scanBlob(event: { tenantId: string; payload: unknown }): Promise<void> {
    const { blobId, seq } = blobScanSchema.parse(event.payload);
    const tenant = parseTenantId(event.tenantId);

    const row = await readBlob(tenant, blobId);
    // Contenu absent (ou d'un autre tenant : la RLS le cache), génération périmée, verdict déjà rendu : rien à faire.
    if (row === null) return;
    if (Number(row.scan_seq) !== seq) return;
    if (row.scanned_seq !== null && Number(row.scanned_seq) >= seq) return;
    const size = Number(row.size_bytes);
    const leaseEnd = Date.now() + SCAN_LEASE_SECONDS * 1000;

    let verdict: Verdict;
    let engine: string;
    let media: ReturnType<typeof sniffMedia> = null;
    let locked: boolean | null = null;
    let macros: boolean | null = null;
    if (size > deps.maxBytes) {
      verdict = { status: 'unscannable', reason: 'too_large', signature: null };
      engine = 'none';
    } else {
      let got: Awaited<ReturnType<BlobStorage['get']>>;
      try {
        got = await storage.get(blobKey(tenant, blobId));
      } catch (error) {
        if (!(error instanceof BlobNotFoundError)) throw error;
        // Objet absent : si le contenu a disparu entre-temps, rien à faire ; sinon c'est une perte de données,
        // qui doit finir dans la file des échecs plutôt que laisser le contenu `pending` en silence.
        if ((await readBlob(tenant, blobId)) === null) return;
        throw new ScanFailedError('object-missing');
      }
      if (got.size !== size) {
        await got.body.cancel().catch(() => undefined);
        integrityAlert(blobId);
        throw new ScanFailedError('integrity');
      }
      const checked = verified(got.body, { size, sha256: row.sha256 });
      const result = await scanner.scan(
        checked.stream,
        size,
        AbortSignal.timeout(scanTimeoutMs(size)),
      );
      if (result.kind === 'error') {
        if (checked.mismatch()) {
          integrityAlert(blobId);
          throw new ScanFailedError('integrity');
        }
        logger.warn({ blobId, code: result.code }, 'analyse sans verdict');
        throw new ScanFailedError(result.code);
      }
      verdict = classify(result);
      // Après le verdict : si clamd est devenu injoignable, l'événement est repris.
      engine = await scanner.version();
      locked = checked.locked();
      if (verdict.status === 'clean') {
        const left = Math.max(1, leaseEnd - VERDICT_MARGIN_MS - Date.now());
        const signal = AbortSignal.timeout(left);
        let seen = checked.macros();
        /** Celui des morceaux vaut pour le contenu. */
        const parts: { verdict: Verdict } = { verdict };
        const reason = await secondRead(
          blobKey(tenant, blobId),
          { blobId, size, sha256: row.sha256 },
          checked,
          signal,
          {
            onMacros: () => {
              seen = true;
            },
            onFragment: async (fragment) => {
              parts.verdict = await scanFragment(blobId, fragment, signal);
              return parts.verdict.status === 'clean';
            },
          },
        );
        verdict =
          reason === null ? parts.verdict : { status: 'unscannable', reason, signature: null };
        if (verdict.status === 'clean') {
          media = sniffMedia(checked.head(), size > checked.head().length);
          macros = seen;
        } else {
          // Un document non analysable peut être libéré par qui l'a déposé : ce qui a été vu doit rester dit.
          macros = seen && verdict.status === 'unscannable' ? true : null;
        }
      }
    }

    const written = await writeVerdict(tenant, blobId, seq, verdict, engine, media, {
      locked,
      macros,
    });
    logger.info(
      {
        blobId,
        seq,
        written,
        status: verdict.status,
        ...(verdict.status === 'unscannable' ? { reason: verdict.reason } : {}),
        // Le nom d'une signature est permis dans les journaux.
        ...(verdict.status !== 'clean' && verdict.signature !== null
          ? { signature: verdict.signature }
          : {}),
      },
      written ? 'verdict d’analyse écrit' : 'verdict d’analyse périmé ignoré',
    );
  }

  return {
    handlers: { [BLOB_STORED]: [scanBlob], [BLOB_RESCAN]: [scanBlob] },
    lane: {
      name: 'scan',
      filter: { types: [BLOB_STORED, BLOB_RESCAN], priorityTypes: [BLOB_STORED] },
      batchSize: 1,
      leaseSeconds: SCAN_LEASE_SECONDS,
    },
  };
}
