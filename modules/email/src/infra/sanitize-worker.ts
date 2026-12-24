// Fil séparé : analyse et assainit un message HTML (D-77). Listes blanches d'éléments et
// d'attributs (DOMPurify), puis réécriture des liens, des images et du CSS. Aucun accès au réseau :
// jsdom ne charge rien et n'exécute aucun script.
import { parentPort } from 'node:worker_threads';
import * as csstree from 'css-tree';
import createDOMPurify from 'dompurify';
import { JSDOM } from 'jsdom';
import type { SanitizeRequest, SanitizeResult } from './sanitize.ts';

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

function tooDeep(root: Element): boolean {
  // Sans récursion : la profondeur est justement ce qui n'est pas sûr.
  let depth = 0;
  let node: Element | null = root;
  while (node !== null) {
    if (node.firstElementChild !== null) {
      node = node.firstElementChild;
      depth += 1;
      if (depth > MAX_DEPTH) return true;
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

parentPort?.on('message', (request: SanitizeRequest) => {
  let result: SanitizeResult;
  try {
    result = sanitize(request);
  } catch {
    result = { textOnly: true };
  }
  parentPort?.postMessage(result);
});
parentPort?.postMessage('ready');
