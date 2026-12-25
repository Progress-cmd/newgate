// Quota et taille maximale (D-45, D-47) : droits d'usage, jamais un nom d'offre (D-21).

const GIB = 2 ** 30;
const MIB = 2 ** 20;

export function quotaLimitBytes(entitlements: { storageGb: number }): number {
  return entitlements.storageGb * GIB;
}

/** Volume qu'une personne peut envoyer en 24 h (D-119). */
export function dailyLimitBytes(entitlements: { uploadGbPerDay: number }): number {
  return entitlements.uploadGbPerDay * GIB;
}

/** Taille maximale d'un fichier : le plus petit du droit d'usage et du plafond de déploiement. */
export function effectiveMaxFileBytes(
  entitlements: { maxFileSizeMb: number },
  deploymentCapBytes: number,
): number {
  return Math.min(entitlements.maxFileSizeMb * MIB, deploymentCapBytes);
}
