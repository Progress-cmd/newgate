// Marque d'un message importé (D-106) : écrite par l'import, lue par l'affichage de l'expéditeur.

/** Serveur d'authentification que NewGate écrit en tête d'un message importé : rien n'a été vérifié. */
export const IMPORT_AUTHSERV = 'newgate.import';
/** En-tête qui relie un message importé à son import et à son empreinte. */
export const IMPORT_HEADER = 'header:X-NewGate-Import:asRaw:all';

/**
 * Marque posée au-dessus des en-têtes d'origine. Le premier `Authentication-Results` fait foi
 * (sender-check.ts) : celui de Gmail, ou un faux, ne peut donc plus passer pour le nôtre. Dans le
 * message plutôt qu'en mot-clé, pour qu'aucun autre client ne puisse l'ôter.
 */
export const importMark = (importId: string, fingerprint: string): string =>
  `Authentication-Results: ${IMPORT_AUTHSERV}; none\r\nX-NewGate-Import: ${importId} ${fingerprint}\r\n`;

/** Import et empreinte d'un message importé ; null pour tout autre. Seul le premier en-tête compte. */
export function readImportMark(
  headers: readonly string[] | null | undefined,
): { importId: string; fingerprint: string } | null {
  const match = /^ ([0-9a-f-]{36}) ([0-9a-f]{64})(?:\r?\n|$)/.exec(headers?.[0] ?? '');
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { importId: match[1], fingerprint: match[2] };
}
