// Transferts de contenu (D-51) : téléversements et téléchargements tiennent une connexion et un flux S3
// pendant toute leur durée. Leur nombre est borné sur l'instance (503) et par utilisateur (429), et un
// téléversement plus lent que le débit minimal est coupé (protection contre le slowloris).
import { pipeline, type Readable, Transform, type TransformCallback } from 'node:stream';
import { ProblemError } from '@newgate/platform/http';

export type Release = () => void;

/**
 * `preview` : les requêtes de la visionneuse, au plafond par utilisateur à part (D-95). `archive` : une archive ZIP,
 * qui peut durer des heures ; une seule à la fois, sans gêner les autres transferts de l'utilisateur. `editor` : ce que
 * lisent et enregistrent les éditeurs ; des envois en cours ne doivent pas faire refuser un enregistrement.
 */
export type TransferKind = 'transfer' | 'preview' | 'archive' | 'editor';

/** Requêtes d'aperçu simultanées par utilisateur : un PDF mal construit en ouvre jusqu'à 11 (D-95). */
export const PREVIEW_MAX_CONCURRENT_PER_USER = 16;

export interface TransferGate {
  /** Une place libérée par la fonction rendue (idempotente), ou la raison du refus. */
  acquire(userKey: string, kind?: TransferKind): Release | 'busy' | 'user-busy';
}

export function createTransferGate(limits: {
  global: number;
  perUser: number;
  previewPerUser?: number;
}): TransferGate {
  // Un seul total pour l'instance ; un décompte par utilisateur pour chaque sorte.
  let total = 0;
  const pools = {
    transfer: { limit: limits.perUser, users: new Map<string, number>() },
    preview: {
      limit: limits.previewPerUser ?? PREVIEW_MAX_CONCURRENT_PER_USER,
      users: new Map<string, number>(),
    },
    archive: { limit: 1, users: new Map<string, number>() },
    editor: { limit: limits.perUser, users: new Map<string, number>() },
  };
  return {
    acquire(userKey, kind = 'transfer') {
      if (total >= limits.global) return 'busy';
      const { limit, users: perUser } = pools[kind];
      const mine = perUser.get(userKey) ?? 0;
      if (mine >= limit) return 'user-busy';
      total += 1;
      perUser.set(userKey, mine + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        total -= 1;
        const left = (perUser.get(userKey) ?? 1) - 1;
        if (left === 0) perUser.delete(userKey);
        else perUser.set(userKey, left);
      };
    },
  };
}

/** Délai suggéré quand les transferts sont saturés. */
const TRANSFER_RETRY_SECONDS = '5';

const saturated = () =>
  new ProblemError({
    status: 503,
    slug: 'unavailable',
    title: 'Service momentanément saturé',
    headers: { 'retry-after': TRANSFER_RETRY_SECONDS },
  });

/** Une place de transfert, ou 503 (instance saturée) / 429 (trop de transferts pour ce client). */
export function acquireTransfer(gate: TransferGate, key: string, kind?: TransferKind): Release {
  const slot = gate.acquire(key, kind);
  if (slot === 'busy') throw saturated();
  if (slot === 'user-busy') {
    throw new ProblemError({
      status: 429,
      ...(kind === 'archive'
        ? { slug: 'archive-in-progress', title: 'Une archive est déjà en cours' }
        : { slug: 'too-many-transfers', title: 'Trop de transferts simultanés' }),
      headers: { 'retry-after': TRANSFER_RETRY_SECONDS },
    });
  }
  return slot;
}

/**
 * Vérifications de ticket d'aperçu, chacune tenant une connexion du pool de `drive` (5) : `atOnce` reste
 * au-dessous du pool, qui sert tous les tenants. `perKey` (par adresse) laisse passer la rafale de pdf.js
 * (11 plages simultanées mesurées) ; `pending` borne la file de l'instance.
 */
export const PREVIEW_CHECK_LIMITS = {
  perKey: 16,
  atOnce: 3,
  pending: 64,
  maxWaitMs: 5000,
} as const;

export type CheckGate = <T>(key: string, check: () => Promise<T>) => Promise<T>;

/**
 * Borne en mémoire, à passer avant la base : au plus `atOnce` vérifications à la fois, les autres attendent
 * leur tour sans rien tenir ; 429 au-delà de `perKey` en cours ou en attente pour une clé, 503 au-delà de
 * `pending` en tout ou après `maxWaitMs` d'attente.
 */
export function createCheckGate(limits: {
  perKey: number;
  atOnce: number;
  pending: number;
  maxWaitMs: number;
}): CheckGate {
  const admitted = createTransferGate({ global: limits.pending, perUser: limits.perKey });
  const waiting: (() => void)[] = [];
  let running = 0;
  /** Attend la place d'une vérification qui finit ; au-delà de `maxWaitMs`, sort de la file (503). */
  const turn = () =>
    new Promise<void>((resolve, reject) => {
      const take = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(take), 1);
        reject(saturated());
      }, limits.maxWaitMs);
      waiting.push(take);
    });
  return async (key, check) => {
    const leave = acquireTransfer(admitted, key);
    try {
      if (running < limits.atOnce) running += 1;
      // La place d'une vérification qui finit passe directement à la suivante : `running` ne bouge pas.
      else await turn();
      try {
        return await check();
      } finally {
        const next = waiting.shift();
        if (next === undefined) running -= 1;
        else next();
      }
    } finally {
      leave();
    }
  };
}

export class TransferTooSlowError extends Error {
  constructor() {
    super('transfert plus lent que le débit minimal');
    this.name = 'TransferTooSlowError';
  }
}

export interface RateMeter extends Transform {
  /** Vrai si le transfert a été coupé pour lenteur. */
  readonly tooSlow: boolean;
}

/**
 * Flux de passage qui coupe le transfert (TransferTooSlowError) si moins de `bytes` octets passent
 * pendant une fenêtre de `windowMs`. La surveillance s'arrête à la fin ou à la fermeture du flux.
 */
export function minimumRate(opts: {
  bytes: number;
  windowMs: number;
  /** Seulement si des octets attendent le lecteur : une source lente n'est pas de son fait. */
  whenReaderStalls?: boolean;
}): RateMeter {
  let received = 0;
  let tooSlow = false;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      received += chunk.length;
      callback(null, chunk);
    },
  });
  const timer = setInterval(() => {
    if (received < opts.bytes && (opts.whenReaderStalls !== true || meter.readableLength > 0)) {
      tooSlow = true;
      clearInterval(timer);
      meter.destroy(new TransferTooSlowError());
      return;
    }
    received = 0;
  }, opts.windowMs);
  const stop = () => {
    clearInterval(timer);
  };
  meter.once('end', stop);
  meter.once('finish', stop);
  meter.once('close', stop);
  return Object.defineProperty(meter, 'tooSlow', { get: () => tooSlow }) as RateMeter;
}

/**
 * Corps d'un retrait passé par le débit minimal (D-51) : un lecteur qui cesse de lire bloque le
 * flux (contre-pression), le débit tombe et le transfert est coupé. La source (objet S3) est
 * détruite avec lui, quelle que soit la cause : coupure, fin du lecteur ou erreur.
 */
export function meteredDownload(
  source: Readable,
  rate: { bytes: number; windowMs: number },
): RateMeter {
  const meter = minimumRate({ ...rate, whenReaderStalls: true });
  pipeline(source, meter, () => undefined);
  return meter;
}
