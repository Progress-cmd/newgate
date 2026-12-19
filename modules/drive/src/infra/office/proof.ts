// Vérification de la signature que Collabora pose sur chaque demande WOPI (clés de preuve, MS-WOPI).
// Elle prouve que Collabora a émis la demande, pas qu'une session d'édition l'a voulue : le jeton
// d'édition reste la seconde preuve (docs/securite/office.md).
import { createVerify, type KeyObject } from 'node:crypto';

export interface ProofKeys {
  current: KeyObject;
  /** Ancienne clé de Collabora ; identique à la courante tant qu'elle n'a pas tourné. */
  old: KeyObject;
}

export interface ProofInput {
  /** Jeton d'édition, tel que lu dans la demande. */
  accessToken: string;
  /** URL complète de la demande, requête comprise, **reconstruite depuis la configuration**. */
  url: string;
  /** En-tête `X-WOPI-TimeStamp` : tics de 100 ns depuis le 1er janvier de l'an 1 (.NET). */
  timestamp: string;
  /** En-têtes `X-WOPI-Proof` et `X-WOPI-ProofOld`, en base64. */
  proof: string;
  proofOld: string;
  now: Date;
}

/** Tics .NET du 1er janvier 1970. */
const UNIX_EPOCH_TICKS = 621_355_968_000_000_000n;
const TICKS_PER_MS = 10_000n;
/** Écart toléré entre l'horloge de Collabora et la nôtre : 20 minutes. */
const MAX_SKEW_TICKS = 20n * 60n * 1000n * TICKS_PER_MS;
const MAX_INT64 = (1n << 63n) - 1n;

/** Longueur maximale d'une signature en base64 : RSA 8192 bits = 1 024 octets. */
const MAX_SIGNATURE_CHARS = 1_400;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DIGITS = /^[0-9]{1,19}$/;

function lengthPrefixed(value: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(value.length);
  return Buffer.concat([head, value]);
}

/**
 * Le message signé : jeton, URL en majuscules et horodatage (8 octets), chacun précédé de sa
 * longueur sur 4 octets gros-boutiste. Seules les lettres ASCII passent en majuscules : l'URL est en
 * ASCII, et `toUpperCase` changerait la longueur de certains caractères (ß).
 */
function signedMessage(accessToken: string, url: string, timestamp: bigint): Buffer {
  const stamp = Buffer.alloc(8);
  stamp.writeBigInt64BE(timestamp);
  return Buffer.concat([
    lengthPrefixed(Buffer.from(accessToken, 'utf8')),
    lengthPrefixed(
      Buffer.from(
        url.replace(/[a-z]/g, (c) => c.toUpperCase()),
        'utf8',
      ),
    ),
    lengthPrefixed(stamp),
  ]);
}

function decodeSignature(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length > MAX_SIGNATURE_CHARS || !BASE64.test(value)) {
    return null;
  }
  return Buffer.from(value, 'base64');
}

function signatureMatches(key: KeyObject, message: Buffer, signature: Buffer | null): boolean {
  if (signature === null) return false;
  try {
    return createVerify('RSA-SHA256').update(message).verify(key, signature);
  } catch {
    return false;
  }
}

/**
 * Vrai si la demande porte une signature de Collabora, récente (20 minutes d'écart au plus, dans les
 * deux sens). Une entrée fausse ou absente donne `false`, jamais une exception.
 * Accepté : `proof` avec la clé courante ou l'ancienne, ou `proofOld` avec la courante (Collabora a
 * changé de clé depuis la dernière lecture de la découverte).
 */
export function verifyProof(keys: ProofKeys, input: ProofInput): boolean {
  try {
    const { accessToken, url, timestamp, proof, proofOld, now } = input;
    if (typeof accessToken !== 'string' || typeof url !== 'string') return false;
    if (typeof timestamp !== 'string' || !DIGITS.test(timestamp)) return false;
    const stamp = BigInt(timestamp);
    if (stamp > MAX_INT64) return false;
    const nowMs = now.getTime();
    if (!Number.isFinite(nowMs)) return false;
    const nowTicks = BigInt(nowMs) * TICKS_PER_MS + UNIX_EPOCH_TICKS;
    const skew = stamp > nowTicks ? stamp - nowTicks : nowTicks - stamp;
    if (skew > MAX_SKEW_TICKS) return false;

    const message = signedMessage(accessToken, url, stamp);
    const signature = decodeSignature(proof);
    if (signatureMatches(keys.current, message, signature)) return true;
    if (signatureMatches(keys.old, message, signature)) return true;
    return signatureMatches(keys.current, message, decodeSignature(proofOld));
  } catch {
    return false;
  }
}
