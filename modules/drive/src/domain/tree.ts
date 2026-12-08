// Règles de l'arborescence (D-44) : profondeur bornée, aucun cycle.

export const MAX_DEPTH = 64;

export type MoveCheck = { ok: true } | { ok: false; reason: 'cycle' | 'depth' };

/**
 * Peut-on déplacer `nodeId` sous la cible ? `targetAncestors` va de la cible à la racine (cible
 * comprise) ; `targetDepth` est la profondeur de la cible (racine = 1) ; `subtreeHeight` la hauteur
 * du sous-arbre déplacé (1 pour un fichier ou un dossier vide).
 */
export function canMove(input: {
  nodeId: string;
  targetAncestors: readonly string[];
  targetDepth: number;
  subtreeHeight: number;
}): MoveCheck {
  if (input.targetAncestors.includes(input.nodeId)) return { ok: false, reason: 'cycle' };
  if (input.targetDepth + input.subtreeHeight > MAX_DEPTH) return { ok: false, reason: 'depth' };
  return { ok: true };
}
