// Classement des détections de clamd en verdict (D-89, D-90). Pur : sans I/O.
import type { ScanReason } from './scan.ts';

/** Ce que clamd a dit d'un flux analysé jusqu'au bout. */
export type ScanOutcome = { kind: 'ok' } | { kind: 'found'; signature: string };

export type Verdict =
  | { status: 'clean' }
  | { status: 'infected'; signature: string }
  | { status: 'unscannable'; reason: ScanReason; signature: string | null };

/**
 * Noms des détections heuristiques de clamd qui ne disent pas « maliciel » mais « contenu non analysable »
 * (`docs/notes/clamav-pdfjs-1.3.md`, F4), avec la raison de D-90 :
 * - `encrypted` : archive ou document chiffré (`AlertEncryptedArchive yes` ; `Encrypted.PDF` seulement si
 *   `AlertEncryptedDoc yes`, que D-88 laisse à `no`) ;
 * - `bomb` : archive piégée, c'est-à-dire entrées recouvrantes, imbrication, nombre de fichiers, taille décompressée ;
 * - `limits` : délai ou taille de fichier de clamd, limites des courriels.
 * `bomb` reste sur les noms relevés ; tout autre `Heuristics.Limits.Exceeded.*` vaut `limits` et tout autre
 * `Heuristics.Encrypted.*` (`EGG` compris) vaut `encrypted`, par préfixe exact. Tout le reste, `Heuristics.*` compris,
 * vaut `infected` (AV17) : un nom inconnu ne rend jamais un contenu « libérable » par son déposant.
 *
 * Régénérer la liste complète des noms `Heuristics.*` de la version de clamd en service :
 *   docker run --rm --entrypoint sh "$CLAMAV_IMAGE" \
 *     -c 'grep -ao "Heuristics\.[A-Za-z0-9._:-]*" /usr/lib/libclamav.so | sort -u'
 * (`CLAMAV_IMAGE` : `packages/testing/src/clamav.ts`), à reprendre à chaque montée de version de l'image.
 */
const HEURISTIC_REASONS: Readonly<Record<string, ScanReason>> = {
  'Heuristics.Encrypted.Zip': 'encrypted',
  'Heuristics.Encrypted.7Zip': 'encrypted',
  'Heuristics.Encrypted.RAR': 'encrypted',
  'Heuristics.Encrypted.PDF': 'encrypted',
  'Heuristics.Zip.OverlappingFiles': 'bomb',
  'Heuristics.Limits.Exceeded.MaxRecursion': 'bomb',
  'Heuristics.Limits.Exceeded.MaxFiles': 'bomb',
  'Heuristics.Limits.Exceeded.MaxScanSize': 'bomb',
  'Heuristics.Limits.Exceeded.MaxScanTime': 'limits',
  'Heuristics.Limits.Exceeded.MaxFileSize': 'limits',
  'Heuristics.Limits.Exceeded.EmailHeaderBytes': 'limits',
  'Heuristics.Limits.Exceeded.EmailHeaders': 'limits',
  'Heuristics.Limits.Exceeded.EmailLineFoldCnt': 'limits',
  'Heuristics.Limits.Exceeded.EmailMIMEArguments': 'limits',
  'Heuristics.Limits.Exceeded.EmailMIMEPartsPerMessage': 'limits',
};

export function classify(result: ScanOutcome): Verdict {
  if (result.kind === 'ok') return { status: 'clean' };
  // `Object.hasOwn` : un nom comme `__proto__` ou `constructor` ne doit rien trouver.
  const reason = Object.hasOwn(HEURISTIC_REASONS, result.signature)
    ? HEURISTIC_REASONS[result.signature]
    : undefined;
  if (reason !== undefined) {
    return { status: 'unscannable', reason, signature: result.signature };
  }
  // Préfixes exacts (casse comprise) : libclamav émet d'autres noms de limites que ceux relevés, et un gros fichier
  // sain ne doit pas devenir « maliciel » sans libération possible.
  if (result.signature.startsWith('Heuristics.Limits.Exceeded.')) {
    return { status: 'unscannable', reason: 'limits', signature: result.signature };
  }
  if (result.signature.startsWith('Heuristics.Encrypted.')) {
    return { status: 'unscannable', reason: 'encrypted', signature: result.signature };
  }
  return { status: 'infected', signature: result.signature };
}
