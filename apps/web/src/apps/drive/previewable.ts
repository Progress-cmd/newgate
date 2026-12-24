// Ce que la visionneuse parcourt et pourquoi elle refuse (D-90, D-94). Pur : l'interface ne devine jamais la
// taille ni les pixels, et la liste peut être périmée : le refus du serveur l'emporte toujours.
import type { DriveNode } from '../../lib/api.ts';
import type { ScanInfo } from './scan-status.tsx';

export const previewableRows = (rows: readonly DriveNode[]) =>
  rows.filter(
    (n) =>
      n.kind === 'file' && n.preview !== null && (n.scan === null || n.scan.status === 'clean'),
  );

/** Rang parmi les fichiers prévisualisables ; nul pour un autre fichier, ou parti de la liste. */
export function positionOf(
  rows: readonly DriveNode[],
  nodeId: string,
): { index: number; total: number } | null {
  const list = previewableRows(rows);
  const index = list.findIndex((n) => n.nodeId === nodeId);
  return index === -1 ? null : { index: index + 1, total: list.length };
}

/**
 * Fichier prévisualisable suivant ou précédent, sans boucle. `lastIndex` : dernier rang connu (dans toutes les
 * lignes) d'un fichier qui a quitté la liste, d'où l'on repart.
 */
export function neighbourOf(
  rows: readonly DriveNode[],
  nodeId: string,
  lastIndex: number,
  direction: -1 | 1,
): DriveNode | null {
  const found = rows.findIndex((n) => n.nodeId === nodeId);
  const after = found === -1 ? lastIndex : found + 1;
  const before = found === -1 ? lastIndex : found;
  const candidates = direction === 1 ? rows.slice(after) : rows.slice(0, before).reverse();
  return previewableRows(candidates)[0] ?? null;
}

export type Refusal =
  | 'format'
  | 'too-large'
  | 'disabled'
  | 'pending'
  | 'infected'
  | 'unscannable'
  | 'released'
  | 'protected'
  | 'scan-too-large';

/** Refus d'analyse du serveur (types RFC 9457 des 409) et statut qu'ils disent. */
const SERVER_STATUS: Readonly<Record<string, ScanInfo['status']>> = {
  'scan-pending': 'pending',
  'file-infected': 'infected',
  'file-unscannable': 'unscannable',
};
const SCAN_REASONS = ['encrypted', 'bomb', 'limits', 'too_large'] as const;

function fromScan(scan: ScanInfo): Refusal | null {
  switch (scan.status) {
    case 'clean':
      return null;
    case 'pending':
    case 'infected':
      return scan.status;
    case 'unscannable':
      if (scan.reason === 'too_large') return 'scan-too-large';
      if (scan.reason === 'protected') return 'protected';
      return scan.released ? 'released' : 'unscannable';
  }
}

/**
 * Raison d'indisponibilité, et l'analyse qui décide de la mention et du téléchargement. `apiReason` : la raison
 * d'un 422 (`format`, `too-large`, `disabled`) ou le type d'un 409 ; `detail` : la raison d'analyse d'un 409.
 */
export function refusalOf(
  scan: ScanInfo | null,
  apiReason: string | null,
  detail?: string,
): { kind: Refusal; scan: ScanInfo | null } | null {
  const status = apiReason === null ? undefined : SERVER_STATUS[apiReason];
  const effective: ScanInfo | null =
    status === undefined || scan?.status === status
      ? scan
      : {
          status,
          reason: SCAN_REASONS.find((r) => r === detail) ?? null,
          signature: null,
          released: false,
          mine: scan?.mine ?? false,
        };
  const kind = effective === null ? null : fromScan(effective);
  if (kind !== null) return { kind, scan: effective };
  if (apiReason === 'format' || apiReason === 'too-large' || apiReason === 'disabled') {
    return { kind: apiReason, scan };
  }
  return null;
}
