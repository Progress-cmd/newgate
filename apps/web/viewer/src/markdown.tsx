// Mise en forme d'un fichier Markdown (D-127), chargée seulement pour lui. Le fichier est non fiable : son HTML reste
// du texte, aucune image n'est demandée, et seuls les liens web et courriel s'ouvrent, au clic, dans un nouvel onglet.
import type { ComponentProps, MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import Markdown, { type Components, type Options } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { canBeParsed, giveUp } from './markdown-limits.ts';
import type { TextKey } from './texts.ts';

const OPENABLE = /^(https?|mailto):/i;
/** Propriétés en tête d'une note, entre deux lignes de tirets. */
const PROPERTIES = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const TITLE = /^h[1-6]$/;
/** Devant les repères tirés des titres : ils ne se confondent avec aucun élément de la page. */
const ANCHOR = 'doc-';

/** Ce qu'il faut d'un nœud de l'arbre HTML pour lire son texte et lui donner un repère. */
interface TreeNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: TreeNode[];
}

const textOf = (node: TreeNode): string =>
  node.type === 'text' ? (node.value ?? '') : (node.children ?? []).map(textOf).join('');

/** Repère d'un titre, comme GitHub et les éditeurs de Markdown l'écrivent dans leurs sommaires. */
const slugOf = (title: string): string =>
  title
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .replaceAll(' ', '-');

/** Greffon : un repère par titre, numéroté s'il est déjà pris. Celui des notes a le sien, que leurs appels citent. */
function titleAnchors() {
  return (tree: TreeNode) => {
    const times = new Map<string, number>();
    const taken = new Set<string>();
    const visit = (node: TreeNode) => {
      if (
        node.tagName !== undefined &&
        TITLE.test(node.tagName) &&
        node.properties?.id === undefined
      ) {
        const slug = slugOf(textOf(node));
        let count = times.get(slug) ?? 0;
        let name = count === 0 ? slug : `${slug}-${String(count)}`;
        while (taken.has(name)) {
          count += 1;
          name = `${slug}-${String(count)}`;
        }
        times.set(slug, count + 1);
        taken.add(name);
        node.properties = { ...node.properties, id: ANCHOR + name, tabIndex: -1 };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** Va au repère, sans changer l'adresse : un lien ordinaire ajouterait une étape à l'historique de l'onglet. */
function follow(event: MouseEvent<HTMLAnchorElement>, target: HTMLElement): void {
  event.preventDefault();
  const asked = event.currentTarget.getAttribute('href')?.slice(1) ?? '';
  let name = asked;
  try {
    name = decodeURIComponent(asked);
  } catch {
    // Un repère mal écrit se cherche tel quel.
  }
  const wanted = [name, ANCHOR + name.toLowerCase()];
  const found = [...target.querySelectorAll<HTMLElement>('[id]')].find((e) =>
    wanted.includes(e.id),
  );
  if (found === undefined) return;
  if (!found.hasAttribute('tabindex')) found.tabIndex = -1;
  found.scrollIntoView();
  found.focus({ preventScroll: true });
}

function componentsFor(target: HTMLElement, text: (key: TextKey) => string): Components {
  return {
    a: ({ href = '', children, ...props }: ComponentProps<'a'> & { node?: unknown }) => {
      if (href.startsWith('#')) {
        // Tout sauf le nœud d'origine, que React écrirait dans la page.
        const rest = Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'node'));
        return (
          <a
            {...rest}
            href={href}
            onClick={(event) => {
              follow(event, target);
            }}
          >
            {children}
          </a>
        );
      }
      if (!OPENABLE.test(href)) return <span>{children}</span>;
      return (
        <a href={href} title={href} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    },
    img: ({ alt }) => (
      <span className="picture">{alt ? `${text('picture')} : ${alt}` : text('picture')}</span>
    ),
    input: ({ checked }) => (
      <input
        type="checkbox"
        checked={checked === true}
        disabled
        readOnly
        aria-label={text(checked === true ? 'done' : 'toDo')}
      />
    ),
    // Un code ou un tableau larges défilent seuls, au clavier aussi.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    pre: ({ children }) => <pre tabIndex={0}>{children}</pre>,
    table: ({ children }) => (
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      <div className="table" tabIndex={0}>
        <table>{children}</table>
      </div>
    ),
  };
}

/**
 * Affiche des textes l'un après l'autre dans `target` ; ce qui n'a pas changé y reste en place. Faux : le texte ne se
 * met pas en forme, ou pas dans le temps permis ; `target` est alors vide.
 */
export function markdownWriter(
  target: HTMLElement,
  text: (key: TextKey) => string,
  maxMs = 2000,
): (source: string) => boolean {
  let root: Root | null = null;
  let failed = false;
  const clear = () => {
    root?.unmount();
    root = null;
    target.replaceChildren();
  };
  const options: Options = {
    remarkPlugins: [remarkGfm, giveUp(maxMs)],
    rehypePlugins: [titleAnchors],
    components: componentsFor(target, text),
    remarkRehypeOptions: {
      footnoteLabel: text('notes'),
      footnoteLabelProperties: {},
      footnoteBackLabel: text('backToText'),
    },
  };
  return (source) => {
    failed = !canBeParsed(source);
    if (!failed) {
      root ??= createRoot(target, {
        onUncaughtError: () => {
          failed = true;
        },
      });
      const current = root;
      const properties = PROPERTIES.exec(source);
      try {
        flushSync(() => {
          current.render(
            <>
              {properties !== null && <pre>{properties[1]}</pre>}
              <Markdown {...options}>{source.slice(properties?.[0].length ?? 0)}</Markdown>
            </>,
          );
        });
      } catch {
        failed = true;
      }
    }
    if (failed) clear();
    return !failed;
  };
}

/** Un seul texte, celui d'un fichier. */
export const showMarkdown = (
  target: HTMLElement,
  source: string,
  text: (key: TextKey) => string,
  maxMs?: number,
): boolean => markdownWriter(target, text, maxMs)(source);
