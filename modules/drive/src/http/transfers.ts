// Transferts de contenu (D-51) : téléversements et téléchargements tiennent une connexion et un flux S3
// pendant toute leur durée. Leur nombre est borné sur l'instance (503) et par utilisateur (429), et un
// téléversement plus lent que le débit minimal est coupé (protection contre le slowloris).
import { pipeline, type Readable, Transform, type TransformCallback } from 'node:stream';
import { ProblemError } from '@newgate/platform/http';

export type Release = () => void;

export interface TransferGate {
  /** Une place libérée par la fonction rendue (idempotente), ou la raison du refus. */
  acquire(userKey: string): Release | 'busy' | 'user-busy';
}

export function createTransferGate(limits: { global: number; perUser: number }): TransferGate {
  let total = 0;
  const perUser = new Map<string, number>();
  return {
    acquire(userKey) {
      if (total >= limits.global) return 'busy';
      const mine = perUser.get(userKey) ?? 0;
      if (mine >= limits.perUser) return 'user-busy';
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

/** Une place de transfert, ou 503 (instance saturée) / 429 (trop de transferts pour ce client). */
export function acquireTransfer(gate: TransferGate, key: string): Release {
  const slot = gate.acquire(key);
  if (slot === 'busy') {
    throw new ProblemError({
      status: 503,
      slug: 'unavailable',
      title: 'Service momentanément saturé',
      headers: { 'retry-after': TRANSFER_RETRY_SECONDS },
    });
  }
  if (slot === 'user-busy') {
    throw new ProblemError({
      status: 429,
      slug: 'too-many-transfers',
      title: 'Trop de transferts simultanés',
      headers: { 'retry-after': TRANSFER_RETRY_SECONDS },
    });
  }
  return slot;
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
export function minimumRate(opts: { bytes: number; windowMs: number }): RateMeter {
  let received = 0;
  let tooSlow = false;
  const meter = new Transform({
    transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
      received += chunk.length;
      callback(null, chunk);
    },
  });
  const timer = setInterval(() => {
    if (received < opts.bytes) {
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
  const meter = minimumRate(rate);
  pipeline(source, meter, () => undefined);
  return meter;
}
