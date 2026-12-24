// Fil séparé : analyse et assainit un message HTML (D-77). Listes blanches d'éléments et
// d'attributs (DOMPurify), puis réécriture des liens, des images et du CSS. Aucun accès au réseau :
// jsdom ne charge rien et n'exécute aucun script.
import { parentPort } from 'node:worker_threads';
import * as csstree from 'css-tree';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import {
  type ComposedBody,
  type ComposeRequest,
  MAX_COMPOSED_LENGTH,
  MAX_HTML_BYTES,
  type SanitizeRequest,
  type SanitizeResult,
} from './sanitize.ts';

/** Profondeur d'imbrication au-delà de laquelle le message n'est pas rendu. */
const MAX_DEPTH = 500;

/** Longueur totale des images incluses dans le document rendu. */
const MAX_EMBEDDED = 16 * 2 ** 20;

const ALLOWED_TAGS = [
  ...['a', 'abbr', 'address', 'article', 'aside', 'b', 'big', 'blockquote', 'br', 'caption'],
  ...['center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl'],
  ...['dt', 'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
  ...['header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre'],
  ...['q', 's', 'samp', 'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary'],
  ...['sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time', 'tr', 'tt', 'u', 'ul', 'var'],
  'wbr',
];
const ALLOWED_ATTR = [
  ...['align', 'alt', 'bgcolor', 'border', 'cellpadding', 'cellspacing', 'class', 'color'],
  ...['colspan', 'dir', 'face', 'height', 'href', 'hspace', 'id', 'lang', 'nowrap', 'rowspan'],
  ...['size', 'span', 'src', 'start', 'style', 'title', 'type', 'valign', 'vspace', 'width'],
];
/**
 * Éléments dont le contenu n'est pas du texte à lire : retirés avec ce qu'ils contiennent. Les
 * feuilles de style sont lues à part : DOMPurify jette celles d'Outlook, écrites entre `<!--` et `-->`.
 */
const FORBID_CONTENTS = [
  'style',
  ...['script', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'embed', 'audio'],
  ...['video', 'title', 'select', 'textarea', 'noembed', 'noframes', 'xmp', 'plaintext'],
];

const RASTER = /^data:image\/(?:png|gif|jpe?g|webp);base64,[A-Za-z0-9+/=\s]*$/i;

/** Fonctions CSS qui chargent une ressource ou exécutent du code. */
const FORBIDDEN_FUNCTION =
  /^(?:url|src|image|(?:-webkit-|-moz-)?image-set|(?:-webkit-)?cross-fade|element|-moz-element|expression|paint|attr)$/i;
const FORBIDDEN_PROPERTY = /^(?:behavior|-moz-binding|-ms-.*|src)$/i;
const ALLOWED_AT_RULES = new Set(['media']);

/** Écriture CSS qui redeviendrait du HTML ou un chargement une fois relue (`\3c/style>`). */
const UNSAFE_CSS = /[<\\]|url\(|@import|image-set|expression\(/i;

type CssItem = csstree.ListItem<csstree.CssNode> | null;
type CssList = csstree.List<csstree.CssNode> | null;

function unsafeValue(node: csstree.CssNode): boolean {
  return (
    csstree.find(
      node,
      (inner) =>
        inner.type === 'Url' ||
        // Texte que l'analyseur n'a pas compris (propriété personnalisée, erreur) : refusé.
        inner.type === 'Raw' ||
        (inner.type === 'Function' && FORBIDDEN_FUNCTION.test(inner.name)),
    ) !== null
  );
}

const unsafeText = (node: csstree.CssNode | null) =>
  node !== null && UNSAFE_CSS.test(csstree.generate(node));

/** Garde les règles et déclarations connues pour être inertes. */
function cleanCss(css: string, context: 'stylesheet' | 'declarationList'): string {
  const ast = csstree.parse(css, { context, parseCustomProperty: true });
  csstree.walk(ast, {
    enter(node: csstree.CssNode, item: CssItem, list: CssList) {
      const drop =
        ['Raw', 'Comment', 'CDO', 'CDC'].includes(node.type) ||
        (node.type === 'Atrule' &&
          (!ALLOWED_AT_RULES.has(node.name.toLowerCase()) || unsafeText(node.prelude))) ||
        (node.type === 'Rule' && unsafeText(node.prelude)) ||
        (node.type === 'Declaration' &&
          (FORBIDDEN_PROPERTY.test(node.property) || unsafeValue(node.value) || unsafeText(node)));
      if (drop && item !== null && list !== null) {
        list.remove(item);
        return csstree.walk.skip;
      }
      return undefined;
    },
  });
  const out = csstree.generate(ast);
  // Filet : chaque règle a déjà été contrôlée.
  return UNSAFE_CSS.test(out) ? '' : out;
}

function safely(css: string, context: 'stylesheet' | 'declarationList'): string {
  try {
    return cleanCss(css, context);
  } catch {
    return '';
  }
}

function safeLink(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
}

function remoteImage(value: string): string | null {
  const link = safeLink(value.trim().startsWith('//') ? `https:${value.trim()}` : value);
  return link === null || link.startsWith('mailto:') ? null : link.replace(/^http:/, 'https:');
}

function cidOf(value: string): string | null {
  const match = /^\s*cid:(.+)$/i.exec(value);
  if (match?.[1] === undefined) return null;
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return null;
  }
}

function tooDeep(root: Element, limit = MAX_DEPTH): boolean {
  // Sans récursion : la profondeur est justement ce qui n'est pas sûr.
  let depth = 0;
  let node: Element | null = root;
  while (node !== null) {
    if (node.firstElementChild !== null) {
      node = node.firstElementChild;
      depth += 1;
      if (depth > limit) return true;
      continue;
    }
    while (node !== null && node !== root && node.nextElementSibling === null) {
      node = node.parentElement;
      depth -= 1;
    }
    if (node === null || node === root) return false;
    node = node.nextElementSibling;
  }
  return false;
}

const BLOCKS = new Set(
  'address article aside blockquote center dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section summary table ul'.split(
    ' ',
  ),
);

function textOf(root: Element): string {
  let out = '';
  const line = (count: number) => {
    out = out.replace(/ +$/, '');
    const present = /\n*$/.exec(out)?.[0].length ?? 0;
    if (out !== '' && present < count) out += '\n'.repeat(count - present);
  };
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue ?? '').replace(/[\s\u200b\u200c\ufeff]+/g, ' ');
      out += /(^|[\s])$/.test(out) ? text.trimStart() : text;
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    const tag = element.localName;
    if (tag === 'br') {
      out = `${out.replace(/ +$/, '')}\n`;
      return;
    }
    if (tag === 'img') {
      out += element.getAttribute('alt') ?? '';
      return;
    }
    const block = BLOCKS.has(tag);
    if (block) line(tag === 'div' || tag === 'table' ? 1 : 2);
    if (tag === 'li' || tag === 'tr') line(1);
    if (tag === 'li') out += '- ';
    for (const child of element.childNodes) visit(child);
    if (tag === 'td' || tag === 'th') out += ' ';
    if (tag === 'li' || tag === 'tr') line(1);
    if (block) line(tag === 'div' || tag === 'table' ? 1 : 2);
  };
  visit(root);
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

const BASE_STYLE =
  'body{margin:12px;font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;overflow-wrap:break-word}html{background:#fff}img{max-width:100%;height:auto}';

function sanitize({ html, cids, remoteImages }: SanitizeRequest): SanitizeResult {
  const images = new Map(cids);
  const { window } = new JSDOM('');
  try {
    const parsed = new window.DOMParser().parseFromString(html, 'text/html');
    if (tooDeep(parsed.documentElement)) return { textOnly: true };
    const styles = [...parsed.querySelectorAll('style')].filter(
      (style) =>
        style.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
        style.parentElement?.closest(FORBID_CONTENTS.join()) === null,
    );
    const purify = createDOMPurify(window);
    const root = purify.sanitize(html, {
      ALLOWED_TAGS,
      ALLOWED_ATTR,
      FORBID_CONTENTS,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      // Les liens et les images sont réécrits plus bas, sur leur URL analysée.
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
    }) as unknown as HTMLElement;

    let citesRemoteImages = false;
    let embedded = 0;
    for (const image of root.querySelectorAll('img')) {
      const source = image.getAttribute('src') ?? '';
      image.removeAttribute('src');
      const cid = cidOf(source);
      const remote = remoteImage(source);
      const inline = cid === null ? source.trim() : (images.get(cid) ?? '');
      if (RASTER.test(inline)) {
        // Une même image citée mille fois ne gonfle pas la réponse.
        embedded += inline.length;
        if (embedded <= MAX_EMBEDDED) image.setAttribute('src', inline);
      } else if (remote !== null) {
        citesRemoteImages = true;
        if (remoteImages) image.setAttribute('src', remote);
      }
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.localName !== 'img') element.removeAttribute('src');
      const href = element.getAttribute('href');
      element.removeAttribute('href');
      const link = href === null || element.localName !== 'a' ? null : safeLink(href);
      if (link !== null) {
        element.setAttribute('href', link);
        element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noopener noreferrer');
      }
    }
    for (const element of [root, ...root.querySelectorAll('[style]')]) {
      const style = element.getAttribute('style');
      if (style === null) continue;
      const cleaned = safely(style, 'declarationList');
      if (cleaned === '') element.removeAttribute('style');
      else element.setAttribute('style', cleaned);
    }

    const document = root.ownerDocument.implementation.createHTMLDocument('');
    document.head.replaceChildren();
    const addStyle = (css: string) => {
      const element = document.createElement('style');
      element.textContent = css;
      document.head.append(element);
    };
    addStyle(BASE_STYLE);
    for (const style of styles) {
      const css = safely(style.textContent, 'stylesheet');
      if (css !== '') addStyle(css);
    }
    const body = root.localName === 'body' ? root : root.querySelector('body');
    if (body !== null) document.body.replaceWith(document.importNode(body, true));
    return {
      html: `<!doctype html>\n${document.documentElement.outerHTML}`,
      text: textOf(document.body),
      remoteImages: citesRemoteImages,
    };
  } finally {
    window.close();
  }
}

/** Rédaction (D-107) : ce que l'éditeur sait produire, et ses équivalents d'autres logiciels. */
const COMPOSE_TAGS = [
  ...['a', 'b', 'blockquote', 'br', 'del', 'div', 'em', 'i', 'li', 'ol', 'p', 's', 'strike'],
  ...['strong', 'u', 'ul'],
];
const COMPOSE_MAX_DEPTH = 100;
/** Blocs inconnus de l'éditeur : retirés tels quels, leurs textes se colleraient. */
const FOREIGN_BLOCKS =
  'address,article,aside,caption,center,dd,dl,dt,fieldset,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,main,nav,pre,section,tr';
const BLOCK_TAGS = new Set(['blockquote', 'div', 'li', 'ol', 'p', 'ul']);
/** Mise en forme qu'un texte simple ne sait pas dire. */
const FORMATTING = 'b,del,em,i,ol,s,strike,strong,u,ul';
/** Ce dont la perte ne change rien à la lecture. */
const SILENT_TAGS = new Set(['html', 'head', 'body', 'meta', 'title', 'span', '#comment']);
const VISIBLE_ATTRIBUTES = new Set([
  ...['align', 'background', 'bgcolor', 'color', 'face', 'size', 'style'],
]);

const looksStyled = (element: Element) =>
  element.getAttributeNames().some((name) => VISIBLE_ATTRIBUTES.has(name.toLowerCase()));

/** Fait une ligne de chaque bloc inconnu ; rend vrai s'il y en avait. */
function flattenForeign(body: HTMLElement): boolean {
  const document = body.ownerDocument;
  const foreign = body.querySelectorAll(FOREIGN_BLOCKS);
  for (const cell of body.querySelectorAll('td,th')) cell.append(' ');
  for (const element of foreign) {
    if (element.localName === 'pre') {
      const texts = document.createTreeWalker(element, 4);
      const nodes: Node[] = [];
      while (texts.nextNode() !== null) nodes.push(texts.currentNode);
      for (const node of nodes) {
        const [first = '', ...rest] = (node.nodeValue ?? '').split(/\r?\n/);
        const lines = rest.flatMap((line) => [document.createElement('br'), line]);
        (node as Text).replaceWith(first, ...lines);
      }
    }
    const line = document.createElement('div');
    line.append(...element.childNodes);
    if (element.closest('table') === null || element.localName !== 'tr') element.replaceWith(line);
    else element.closest('table')?.before(line);
  }
  return foreign.length > 0;
}

/**
 * Blancs d'un fragment : ceux de la mise en page de la source disparaissent, ceux qui alignent un texte
 * deviennent insécables, sans quoi le lecteur du message n'en verrait qu'un.
 */
function settleSpaces(root: Element): void {
  const isBlock = (node: Node | null) =>
    node === null || BLOCK_TAGS.has((node as Element).localName) || node.nodeName === 'BR';
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const texts: Text[] = [];
  while (walker.nextNode() !== null) texts.push(walker.currentNode as Text);
  for (const node of texts) {
    let text = node.data;
    if (/[\n\f\r]/.test(text)) {
      const inBlock = node.parentNode === root || isBlock(node.parentNode);
      if (inBlock && isBlock(node.previousSibling)) text = text.replace(/^[ \t]*[\n\f\r]\s*/, '');
      if (inBlock && isBlock(node.nextSibling)) text = text.replace(/[\n\f\r][ \t\n\f\r]*$/, '');
      text = text.replace(/[ \t\n\f\r]*[\n\f\r][ \t\n\f\r]*/g, ' ');
    }
    text = text
      .replaceAll('\t', '    ')
      .replace(/[ \u00a0]{2,}/g, (run) => `${'\u00a0'.repeat(run.length - 1)} `);
    if (text === '') node.remove();
    else if (text !== node.data) node.data = text;
  }
}

/** Lien dont le texte est déjà l'adresse. */
function namesItself(link: Element): boolean {
  const bare = (value: string) =>
    value
      .trim()
      .replace(/^mailto:/i, '')
      .replace(/\/$/, '');
  return bare(link.textContent) === bare(link.getAttribute('href') ?? '');
}

/** Texte simple, ligne par ligne ; lève au-delà de la longueur permise. */
function linesOf(root: Element): string[] {
  const lines: string[] = [];
  let current: string | null = null;
  const flush = () => {
    if (current !== null) lines.push(current);
    current = null;
  };
  const nested = (element: Element, prefix: (line: string, index: number) => string) => {
    flush();
    const inner = linesOf(element).map(prefix);
    if (inner.reduce((sum, line) => sum + line.length + 1, 0) > MAX_COMPOSED_LENGTH) {
      throw new RangeError('texte trop long');
    }
    for (const line of inner) lines.push(line);
  };
  const visit = (node: Node) => {
    if (node.nodeType === 3) {
      // Dans le texte simple, une suite de blancs garde sa longueur, en espaces ordinaires.
      const text = (node.nodeValue ?? '').replace(/[ \u00a0]{2,}/g, (run) =>
        ' '.repeat(run.length),
      );
      if (text !== '') current = (current ?? '') + text;
      return;
    }
    if (node.nodeType !== 1) return;
    const element = node as Element;
    switch (element.localName) {
      case 'br':
        lines.push(current ?? '');
        current = null;
        return;
      case 'blockquote':
        nested(element, (line) => (line === '' || line.startsWith('>') ? `>${line}` : `> ${line}`));
        return;
      case 'ul':
      case 'ol': {
        flush();
        let number = Number(element.getAttribute('start') ?? 1) - 1;
        for (const item of element.childNodes) {
          if ((item as Element).localName !== 'li') {
            // Un texte égaré entre deux éléments se lit aussi : les deux versions disent la même chose.
            visit(item);
            continue;
          }
          flush();
          number += 1;
          const mark = element.localName === 'ol' ? `${String(number)}. ` : '- ';
          nested(item as Element, (line, i) => (i === 0 ? mark : line === '' ? '' : '  ') + line);
        }
        flush();
        return;
      }
      case 'div':
      case 'p':
      case 'li':
        flush();
        for (const child of element.childNodes) visit(child);
        flush();
        return;
      default:
        for (const child of element.childNodes) visit(child);
        if (element.localName === 'a' && element.hasAttribute('href') && !namesItself(element)) {
          const href = (element.getAttribute('href') ?? '').replace(/^mailto:/i, '');
          current = `${current ?? ''} (${href})`;
        }
    }
  };
  for (const child of root.childNodes) visit(child);
  flush();
  return lines;
}

function compose({ compose: html }: ComposeRequest): ComposedBody | 'too-large' {
  const { window } = new JSDOM('');
  try {
    const parsed = new window.DOMParser().parseFromString(html, 'text/html');
    if (tooDeep(parsed.documentElement, COMPOSE_MAX_DEPTH)) return 'too-large';
    const foreign = flattenForeign(parsed.body);
    const purify = createDOMPurify(window);
    const root = purify.sanitize(foreign ? parsed.body.innerHTML : html, {
      ALLOWED_TAGS: COMPOSE_TAGS,
      ALLOWED_ATTR: ['href', 'start'],
      FORBID_CONTENTS,
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
      RETURN_DOM: true,
    }) as unknown as HTMLElement;
    const simplified =
      foreign ||
      purify.removed.some((entry) => {
        if (!('element' in entry)) {
          return VISIBLE_ATTRIBUTES.has(entry.attribute?.name.toLowerCase() ?? '');
        }
        const { nodeName, nodeType } = entry.element;
        if (!SILENT_TAGS.has(nodeName.toLowerCase())) return true;
        return nodeType === 1 && looksStyled(entry.element as unknown as Element);
      });
    for (const element of root.querySelectorAll('[start]')) {
      const start = element.getAttribute('start') ?? '';
      if (element.localName !== 'ol' || !/^\d{1,9}$/.test(start)) element.removeAttribute('start');
    }
    for (const element of root.querySelectorAll('[href]')) {
      const link = element.localName === 'a' ? safeLink(element.getAttribute('href') ?? '') : null;
      if (link === null) element.removeAttribute('href');
      else element.setAttribute('href', link);
    }
    for (const link of root.querySelectorAll('a:not([href])')) link.replaceWith(...link.childNodes);
    settleSpaces(root);
    // Une ligne vide n'a de hauteur, chez le destinataire, qu'avec un retour.
    for (const line of root.querySelectorAll('div,p,li')) {
      if (!line.hasChildNodes()) line.append(root.ownerDocument.createElement('br'));
    }
    const text = linesOf(root).join('\n');
    const clean = root.innerHTML;
    if (text.length > MAX_COMPOSED_LENGTH || clean.length > MAX_HTML_BYTES) return 'too-large';
    const formatted =
      root.querySelector(FORMATTING) !== null ||
      [...root.querySelectorAll('a')].some((link) => !namesItself(link));
    return { html: clean, text, formatted, simplified };
  } finally {
    window.close();
  }
}

parentPort?.on('message', (request: SanitizeRequest | ComposeRequest) => {
  let result: SanitizeResult | ComposedBody | 'too-large';
  try {
    result = 'compose' in request ? compose(request) : sanitize(request);
  } catch {
    result = 'compose' in request ? 'too-large' : { textOnly: true };
  }
  parentPort?.postMessage(result);
});
parentPort?.postMessage('ready');
