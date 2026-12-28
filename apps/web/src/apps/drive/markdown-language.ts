// Couleurs du Markdown dans l'éditeur (D-129), chargées seulement pour lui. Les signes restent visibles : ce qui est mis
// en forme l'est dans l'aperçu.
import { html } from '@codemirror/lang-html';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const style = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--ng-color-accent)', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--ng-color-accent)' },
  { tag: tags.monospace, backgroundColor: 'var(--ng-color-surface)' },
  { tag: [tags.quote, tags.comment], color: 'var(--ng-color-text-muted)' },
  { tag: [tags.processingInstruction, tags.contentSeparator], color: 'var(--ng-color-text-muted)' },
]);

/**
 * Avec Entrée, qui continue une liste ou une citation, et une adresse collée sur un texte choisi, qui en fait un lien.
 * Aucune balise ne se ferme seule : rien ne s'écrit dans le fichier sans avoir été demandé.
 */
export const markdownSupport = [
  markdown({
    base: markdownLanguage,
    completeHTMLTags: false,
    htmlTagLanguage: html({ autoCloseTags: false, matchClosingTags: false }),
  }),
  syntaxHighlighting(style),
];
