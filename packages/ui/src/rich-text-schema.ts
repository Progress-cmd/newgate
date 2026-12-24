// Ce que l'éditeur sait écrire (D-107). La même liste est refaite par core, qui ne croit pas celle-ci.
import type { Extensions } from '@tiptap/core';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Bold } from '@tiptap/extension-bold';
import { Document } from '@tiptap/extension-document';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Italic } from '@tiptap/extension-italic';
import { Link } from '@tiptap/extension-link';
import { BulletList, ListItem, OrderedList } from '@tiptap/extension-list';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Strike } from '@tiptap/extension-strike';
import { Text } from '@tiptap/extension-text';
import { Underline } from '@tiptap/extension-underline';
import { UndoRedo } from '@tiptap/extensions';

/** Une ligne : `<div>`, sans la marge qu'un `<p>` prend chez le destinataire. */
const Line = Paragraph.extend({
  parseHTML: () => [{ tag: 'p' }, { tag: 'div' }],
  renderHTML: () => ['div', 0],
});

/** Tab sort de l'éditeur (WCAG 2.1.2) : l'imbrication d'une liste a ses propres touches. */
const Item = ListItem.extend({
  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.splitListItem(this.name),
      'Mod-]': () => this.editor.commands.sinkListItem(this.name),
      'Mod-[': () => this.editor.commands.liftListItem(this.name),
    };
  },
});

export const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

export const RICH_TEXT_EXTENSIONS: Extensions = [
  Document,
  Line,
  Text,
  HardBreak,
  Bold,
  Italic,
  Underline,
  Strike,
  BulletList,
  OrderedList,
  Item,
  Blockquote,
  UndoRedo,
  Link.configure({
    openOnClick: false,
    autolink: true,
    linkOnPaste: true,
    defaultProtocol: 'https',
    HTMLAttributes: { target: null, rel: null, class: null },
    isAllowedUri: (uri) => SAFE_LINK.test(uri),
  }),
];

const BLOCKS = new Set(['BODY', 'BLOCKQUOTE', 'UL', 'OL']);

/**
 * HTML d'un message, tel que l'éditeur doit le lire : les blancs de mise en page n'y sont pas du texte,
 * et le retour qui donne sa hauteur à une ligne vide n'est pas un saut de ligne de plus.
 */
export function readable(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const texts = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const layout: Node[] = [];
  while (texts.nextNode() !== null) {
    const node = texts.currentNode;
    node.nodeValue = (node.nodeValue ?? '').replace(/[\t\n\f\r]+/g, ' ');
    if (node.nodeValue.trim() === '' && BLOCKS.has(node.parentNode?.nodeName ?? '')) {
      layout.push(node);
    }
  }
  for (const node of layout) node.parentNode?.removeChild(node);
  for (const lineBreak of body.querySelectorAll('br:only-child')) {
    if (lineBreak.parentNode?.childNodes.length === 1 && lineBreak.parentNode !== body) {
      lineBreak.remove();
    }
  }
  return body.innerHTML;
}
