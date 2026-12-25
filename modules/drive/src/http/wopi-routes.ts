// Hôte WOPI (D-85, D-86) : seul chemin par lequel Collabora lit et écrit un fichier. Routes montées à la
// racine de core, jamais publiées. Chaque demande passe, dans cet ordre, le contrôle du jeton (forme),
// de la signature de Collabora, puis de la session en base. La signature ne prouve qu'une chose :
// Collabora a appelé cette adresse. Aucun droit n'en découle (docs/securite/office.md).
import { PassThrough, Readable } from 'node:stream';
import type {} from '@fastify/swagger'; // champs OpenAPI des schémas de route
import type { IdentityApi } from '@newgate/module-identity';
import { type AnyFastifyInstance, keyedRateLimit, ProblemError } from '@newgate/platform/http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LockResult, OfficeApi, OfficeSession } from '../application/office.ts';
import {
  DailyVolumeError,
  FileTooLargeError,
  NotFoundError,
  QuotaExceededError,
  StaleSessionError,
} from '../domain/errors.ts';
import { MAX_EDITABLE_BYTES } from '../domain/office.ts';
import type { OfficeDiscovery } from '../infra/office/discovery.ts';
import { toProblem } from './problems.ts';
import {
  acquireTransfer,
  meteredDownload,
  type TransferGate,
  TransferTooSlowError,
} from './transfers.ts';
import { createProofGuard } from './wopi-proof.ts';

export interface WopiLimits {
  /** Réception d'un contenu, depuis l'arrivée de la demande. Sa réserve dure 2 h : elle ne peut expirer. */
  receiveTimeoutMs: number;
  /**
   * Un enregistrement qui n'a pas pris son numéro d'ordre dans ce délai est abandonné. Collabora coupe
   * au bout de 30 s et renvoie un contenu plus récent ; or Node ne voit pas la coupure tant que le corps
   * attend d'être lu. Parti en retard, l'ancien contenu écraserait le nouveau.
   */
  startTimeoutMs: number;
  /** Débit minimal d'une lecture (D-51). */
  minimumRate: { bytes: number; windowMs: number };
  /** Demandes d'une session d'édition par minute, toutes opérations confondues. */
  perTokenPerMinute: number;
}

export const DEFAULT_WOPI_LIMITS: WopiLimits = {
  receiveTimeoutMs: 10 * 60_000,
  startTimeoutMs: 25_000,
  minimumRate: { bytes: 64 * 1024, windowMs: 60_000 },
  // Très au-dessus d'une édition ; le validateur de Microsoft en demande entre 450 et 600.
  perTokenPerMinute: 600,
};

const header = (request: FastifyRequest, name: string): string => {
  const value = request.headers[name];
  return typeof value === 'string' ? value : '';
};

const refuse = (status: number, slug: string, title: string, headers?: Record<string, string>) =>
  new ProblemError({ status, slug, title, ...(headers === undefined ? {} : { headers }) });

const lockMismatch = (currentLock: string) =>
  refuse(409, 'lock-mismatch', 'Verrou différent', { 'x-wopi-lock': currentLock });

/** Le jeton de l'adresse, s'il est seul et si `Authorization` ne dit pas autre chose ; null sinon. */
function tokenOf(request: FastifyRequest): string | null {
  const query = (request.raw.url ?? '').split('?').slice(1).join('?');
  const [token, ...others] = new URLSearchParams(query).getAll('access_token');
  if (token === undefined || token === '' || others.length > 0) return null;
  const { authorization } = request.headers;
  return authorization === undefined || authorization === `Bearer ${token}` ? token : null;
}

export function registerWopiRoutes(
  app: AnyFastifyInstance,
  deps: {
    office: OfficeApi;
    discovery: Pick<OfficeDiscovery, 'proofKeys' | 'cachedProofKeys'>;
    identity: Pick<IdentityApi, 'getUser'>;
    /** Adresse de core vue par l'éditeur, celle qu'il signe. Origine, sans barre finale. */
    wopiUrl: string;
    /** Origine de l'appli, seule destinataire des messages de l'éditeur. */
    appOrigin: string;
    /** Places de transfert, partagées avec les routes du drive (D-51). */
    transfers: TransferGate;
    limits?: Partial<WopiLimits>;
  },
): void {
  const { office, identity, transfers } = deps;
  const limits = { ...DEFAULT_WOPI_LIMITS, ...deps.limits };
  const guard = createProofGuard({
    discovery: deps.discovery,
    onUnreadable: (error) => {
      const { message } = error as Error;
      app.log.warn({ reason: message }, 'clés de preuve de l’éditeur illisibles');
    },
  });
  // Toutes les demandes viennent de l'adresse de Collabora : une limite par IP serait commune à toutes
  // les sessions, et des jetons inventés suffiraient à les bloquer.
  const perSession = keyedRateLimit(app, { name: 'wopi', perMinute: limits.perTokenPerMinute });
  const sessions = new WeakMap<FastifyRequest, OfficeSession>();

  const sessionOf = (request: FastifyRequest): OfficeSession => {
    const session = sessions.get(request);
    if (session === undefined) throw new NotFoundError();
    return session;
  };

  /** Traduit un refus du module en réponse WOPI. */
  async function run<R>(s: OfficeSession, fn: () => Promise<R>): Promise<R> {
    try {
      return await fn();
    } catch (error) {
      if (
        error instanceof QuotaExceededError ||
        error instanceof DailyVolumeError ||
        error instanceof FileTooLargeError
      ) {
        throw refuse(413, 'file-too-large', 'Fichier trop gros ou espace insuffisant');
      }
      // Le verrou est le bon, mais le contenu vient d'une autre session. Pas 409, réservé par WOPI à un
      // autre verrou : Collabora relirait alors la date, changée, et proposerait d'« abandonner » le
      // texte. Sur 428 il garde le document et dit seulement le refus (mesuré).
      if (error instanceof StaleSessionError) {
        throw refuse(428, 'stale-session', 'Fichier modifié par une autre session');
      }
      throw toProblem(error);
    }
  }

  /** 200 avec la version du contenu, ou 409 avec le verrou en place. */
  async function answer(s: OfficeSession, reply: FastifyReply, result: LockResult) {
    if (!result.ok) throw lockMismatch(result.currentLock);
    const { blobId } = await office.info(s);
    return reply.status(200).header('x-wopi-itemversion', blobId).send();
  }

  async function checkFileInfo(request: FastifyRequest) {
    const s = sessionOf(request);
    return run(s, async () => {
      const file = await office.info(s);
      const user = await identity.getUser(s.tenantId, s.userId);
      return {
        BaseFileName: file.name,
        Size: file.sizeBytes,
        Version: file.blobId,
        SHA256: Buffer.from(file.sha256, 'hex').toString('base64'),
        OwnerId: file.ownerId,
        UserId: s.userId,
        UserFriendlyName: user?.displayName ?? '',
        UserCanWrite: s.canWrite,
        LastModifiedTime: file.at,
        PostMessageOrigin: deps.appOrigin,
        SupportsLocks: true,
        SupportsGetLock: true,
        SupportsUpdate: true,
        UserCanNotWriteRelative: true,
        // Sans cette ligne, l'éditeur réaffiche « Audit du serveur » après coup, et l'ouvre à tous.
        IsAdminUser: false,
        EnableInsertRemoteImage: false,
      };
    });
  }

  async function getFile(request: FastifyRequest, reply: FastifyReply) {
    const s = sessionOf(request);
    const release = acquireTransfer(transfers, `${s.tenantId}:${s.userId}`, 'editor');
    reply.raw.once('close', release);
    if (reply.raw.destroyed) release();
    try {
      const { body, sizeBytes, blobId } = await run(s, () => office.read(s));
      // Lu par Collabora, jamais par un navigateur ; type binaire et nosniff dans tous les cas.
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
      return await reply
        .header('content-type', 'application/octet-stream')
        .header('content-length', sizeBytes)
        .header('x-wopi-itemversion', blobId)
        .send(meteredDownload(Readable.fromWeb(body as never), limits.minimumRate));
    } catch (error) {
      release();
      throw error;
    }
  }

  async function lockOperation(request: FastifyRequest, reply: FastifyReply) {
    const s = sessionOf(request);
    const lockId = header(request, 'x-wopi-lock');
    const oldLock = header(request, 'x-wopi-oldlock');
    return run(s, async () => {
      switch (header(request, 'x-wopi-override')) {
        case 'LOCK':
          return answer(
            s,
            reply,
            await office.lock(s, lockId, oldLock === '' ? undefined : oldLock),
          );
        case 'REFRESH_LOCK':
          return answer(s, reply, await office.refreshLock(s, lockId));
        case 'UNLOCK':
          return answer(s, reply, await office.unlock(s, lockId));
        case 'GET_LOCK':
          return reply
            .status(200)
            .header('x-wopi-lock', await office.getLock(s))
            .send();
        default:
          throw refuse(501, 'not-implemented', 'Opération non prise en charge');
      }
    });
  }

  /** Corps d'un enregistrement : délais, et abandon quand l'éditeur a coupé la demande. */
  function receive(request: FastifyRequest, reply: FastifyReply) {
    const source = request.body instanceof Readable ? request.body : Readable.from([]);
    const body = new PassThrough();
    const aborted = new AbortController();
    let late = false;
    const after = (ms: number, fn: () => void) =>
      setTimeout(fn, Math.max(0, ms - reply.elapsedTime));
    const timers = [
      after(limits.receiveTimeoutMs, () => {
        late = true;
        body.destroy(new TransferTooSlowError());
      }),
      after(limits.startTimeoutMs, () => {
        aborted.abort();
      }),
    ];
    // Suit la réponse et pas seulement le corps : il a pu arriver en entier avant la coupure.
    const closed = () => {
      if (!reply.raw.writableFinished) aborted.abort();
    };
    reply.raw.once('close', closed);
    source.once('end', () => {
      clearTimeout(timers[0]);
    });
    source.on('error', (error) => {
      aborted.abort();
      body.destroy(error);
    });
    // L'erreur atteint l'enregistrement par le flux ; sans lecteur, elle ne doit pas arrêter core.
    body.on('error', () => undefined);
    if (source.destroyed) {
      aborted.abort();
      body.destroy();
    } else source.pipe(body);
    return {
      body: Readable.toWeb(body) as ReadableStream<Uint8Array>,
      signal: aborted.signal,
      isLate: () => late,
      stop: () => {
        for (const timer of timers) clearTimeout(timer);
        reply.raw.off('close', closed);
      },
    };
  }

  /** Contenu écrit : la réponse ne relit pas la base, dont une panne ferait croire à un échec. */
  async function putFile(request: FastifyRequest, reply: FastifyReply) {
    const s = sessionOf(request);
    // Au mieux : la réponse à l'éditeur ne dépend pas de la note d'un refus, ni du numéro qu'elle demande.
    const order = office.startSave(s).catch(() => null);
    try {
      return await store(s, request, reply);
    } catch (error) {
      const at = await order;
      if (at !== null) {
        await office.noteRefusal(s, header(request, 'x-wopi-lock'), at).catch(() => undefined);
      }
      throw error;
    }
  }

  async function store(s: OfficeSession, request: FastifyRequest, reply: FastifyReply) {
    if (header(request, 'x-wopi-override') !== 'PUT') {
      throw refuse(501, 'not-implemented', 'Opération non prise en charge');
    }
    const length = request.headers['content-length'];
    if (length === undefined) throw refuse(411, 'length-required', 'Longueur exigée');
    const size = Number(length);
    if (size > MAX_EDITABLE_BYTES) throw refuse(413, 'file-too-large', 'Fichier trop gros');
    const release = acquireTransfer(transfers, `${s.tenantId}:${s.userId}`, 'editor');
    const received = receive(request, reply);
    try {
      return await run(s, async () => {
        const lockId = header(request, 'x-wopi-lock');
        const result = await office.save(s, lockId, received.body, size, received.signal);
        if (!result.ok) throw lockMismatch(result.currentLock);
        return reply
          .status(200)
          .header('x-wopi-itemversion', result.blobId)
          .send({ LastModifiedTime: result.at });
      });
    } catch (error) {
      if (received.isLate()) throw refuse(408, 'transfer-too-slow', 'Transfert trop lent');
      if (received.signal.aborted && !(error instanceof ProblemError)) {
        throw refuse(503, 'unavailable', 'Enregistrement abandonné');
      }
      throw error;
    } finally {
      // Après la fin de `save`, et non de la réponse : l'envoi vers S3 a pu lui survivre.
      received.stop();
      release();
    }
  }

  app.register(
    (scope, _opts, done) => {
      // Le corps est un document, ou rien : jamais analysé, quel que soit le type annoncé.
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser('*', (_request, payload, next) => {
        next(null, payload);
      });

      scope.addHook('onRequest', async (request, reply) => {
        reply.header('cache-control', 'no-store').header('x-content-type-options', 'nosniff');
        const token = tokenOf(request);
        if (token === null) throw toProblem(new NotFoundError());
        const signed = await guard.accepts({
          accessToken: token,
          // Reconstruite, requête brute comprise : ni Host ni X-Forwarded-Host ne comptent.
          url: `${deps.wopiUrl}${request.raw.url ?? ''}`,
          timestamp: header(request, 'x-wopi-timestamp'),
          proof: header(request, 'x-wopi-proof'),
          proofOld: header(request, 'x-wopi-proofold'),
        });
        if (!signed) {
          request.log.warn('demande WOPI sans signature valable');
          throw refuse(500, 'internal-error', 'Erreur interne');
        }
        const { fileId } = request.params as { fileId: string };
        const session = await office.resolve(token, fileId);
        if (session === null) throw toProblem(new NotFoundError());
        // Après `resolve` : un jeton inconnu ne crée aucun compteur.
        await perSession(request, session.tokenHash);
        sessions.set(request, session);
      });

      // Collabora ne journalise presque plus rien (docs/securite/office.md) : le motif se lit ici.
      scope.addHook('onError', async (request, _reply, error) => {
        if (!(error instanceof ProblemError)) return;
        const { status, slug } = error;
        request.log.info({ status, slug }, 'demande WOPI refusée');
      });

      // Pas de HEAD automatique : la signature ne couvre pas la méthode.
      const options = {
        exposeHeadRoute: false,
        schema: { hide: true },
        config: { rateLimit: false },
      } as const;
      scope.get('/:fileId', options, checkFileInfo);
      scope.get('/:fileId/contents', options, getFile);
      scope.post('/:fileId', options, lockOperation);
      scope.post('/:fileId/contents', options, putFile);
      done();
    },
    { prefix: '/wopi/files' },
  );
}
