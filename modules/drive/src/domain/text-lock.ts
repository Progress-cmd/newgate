// Verrou d'une séance de texte (D-129), rangé avec ceux de l'édition Office : son identifiant dit qui écrit. Pur.
const TEXT_LOCK = /^text:([0-9a-f-]{36}):[0-9a-f]{64}$/;

export const textLockId = (userId: string, tokenHash: string): string =>
  `text:${userId}:${tokenHash}`;

/** Qui tient ce verrou, ou null s'il est à un autre éditeur. */
export const textLockHolder = (lockId: string): string | null =>
  TEXT_LOCK.exec(lockId)?.[1] ?? null;
