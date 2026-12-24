// Du texte brut au contenu de l'éditeur (D-107) : une ligne, un `<div>` ; un `>` en tête, une citation.

/** Au-delà, les `>` restent du texte : une citation hostile n'imbrique pas des milliers de blocs. */
const MAX_DEPTH = 10;

const escaped = (text: string) =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function textToHtml(text: string): string {
  let html = '';
  let depth = 0;
  const goTo = (wanted: number) => {
    html += '<blockquote>'.repeat(Math.max(0, wanted - depth));
    html += '</blockquote>'.repeat(Math.max(0, depth - wanted));
    depth = wanted;
  };
  for (const line of text.split(/\r?\n/)) {
    let rest = line;
    let level = 0;
    while (level < MAX_DEPTH && rest.startsWith('>')) {
      rest = rest.slice(rest.startsWith('> ') ? 2 : 1);
      level += 1;
    }
    goTo(level);
    // Une tabulation serait réduite à une espace : elle garde sa place.
    html += `<div>${escaped(rest.replaceAll('\t', '    '))}</div>`;
  }
  goTo(0);
  return html;
}

/** Lignes d'une signature dans un message ; null : aucune. */
export const signatureBlock = (html: string | null): string | null =>
  html === null ? null : `<div>-- </div>${html}`;

/** Texte de départ d'un message : la place d'écrire, la signature, puis la citation. */
export function startingBody(text: string, signature: string | null): string {
  if (signature === null) return textToHtml(text);
  const quoted = text.replace(/^\n+/, '');
  return `<div></div><div></div>${signature}${quoted === '' ? '' : `<div></div>${textToHtml(quoted)}`}`;
}
